import "server-only";
import type { Deal } from "@/lib/deals";
import type { Lang } from "./i18n";
import { requireAdmin, requireUser } from "./auth";
import { sql } from "./db";
import type { AdjustReason } from "./adjust";
import type { Charge, ChargeMonth } from "./charges";
import type { PackagingItem, PackagingMonth, PackagingMonthRow } from "./packaging";
import { monthRange, shiftMonth, today } from "./format";

/*
 * Staff-level reads call requireUser(); anything exposing costs, margins,
 * profit, payroll or cash calls requireAdmin() itself, so a page that forgets
 * its own check still can't leak those numbers.
 */

export type ListKind = "channel" | "payment" | "expense_category" | "product_category" | "customer_type";
export type Lists = Record<ListKind, string[]>;

export async function getLists(): Promise<Lists> {
  await requireUser();
  const rows = await sql<{ kind: ListKind; value: string }[]>`select kind, value from lists order by kind, position, value`;
  const out: Lists = { channel: [], payment: [], expense_category: [], product_category: [], customer_type: [] };
  for (const r of rows) out[r.kind].push(r.value);
  return out;
}

export async function getListRows() {
  await requireAdmin();
  return sql<{ id: number; kind: ListKind; value: string }[]>`select id, kind, value from lists order by kind, position, value`;
}

/* ── products & stock ─────────────────────────────────────────────── */

// Returns are negative sale lines, so they come back into stock here by
// themselves; adjustments (losses, counts) are signed.
const stockJoin = sql`
  left join (select product_id, sum(qty) as q from purchase_lines group by 1) pu on pu.product_id = p.id
  left join (select product_id, sum(qty * factor) as q, sum(qty * unit_price * (1 - discount_pct / 100)) as rev,
                    sum(qty * unit_cost) as cogs
             from sales group by 1) s on s.product_id = p.id
  left join (select product_id, sum(qty) as q from stock_adjustments group by 1) adj on adj.product_id = p.id
`;
const inStock = sql`(p.opening_stock + coalesce(pu.q, 0) - coalesce(s.q, 0) + coalesce(adj.q, 0))`;

/** A sale line's product, with the variant sold: "Chocolat enrobé · Grand". Needs `s` and `p`. */
export const lineName = sql`(p.name || coalesce(' · ' || s.variant, ''))`;

/** A product's sub-products, in order: same stock, own label and price. */
export type Variant = { label: string; price: number; weight: number };
const variantsCol = sql`
  coalesce((select json_agg(json_build_object('label', v.label, 'price', v.price::float, 'weight', v.weight::float) order by v.position, v.id)
            from product_variants v where v.product_id = p.id), '[]') as variants
`;

export type StaffProduct = {
  id: number; sku: string; name: string; category: string | null; unit: string;
  price: number; in_stock: number; reorder_level: number; active: boolean;
  alt_unit: string | null; alt_factor: number | null; alt_price: number | null;
  variants: Variant[];
  /** Quantity offers the till applies as a discount (lib/deals.ts). */
  deals: Deal[];
};

export async function getProducts({ activeOnly = false } = {}) {
  await requireUser();
  return sql<StaffProduct[]>`
    select p.id, p.sku, p.name, p.category, p.unit, p.price, p.reorder_level, p.active,
           p.alt_unit, p.alt_factor, p.alt_price, p.deals, ${variantsCol},
           ${inStock} as in_stock
    from products p ${stockJoin}
    where ${activeOnly ? sql`p.active` : sql`true`}
    order by p.active desc, p.category nulls last, p.name
  `;
}

export type AdminProduct = StaffProduct & {
  unit_cost: number; opening_stock: number; purchased: number; sold: number;
  stock_value: number; revenue: number; profit: number;
};

export async function getProductsAdmin() {
  await requireAdmin();
  return sql<AdminProduct[]>`
    select p.id, p.sku, p.name, p.category, p.unit, p.price, p.unit_cost, p.opening_stock, p.reorder_level, p.active,
           p.alt_unit, p.alt_factor, p.alt_price, p.deals, ${variantsCol},
           coalesce(pu.q, 0) as purchased, coalesce(s.q, 0) as sold,
           ${inStock} as in_stock,
           ${inStock} * p.unit_cost as stock_value,
           coalesce(s.rev, 0) as revenue, coalesce(s.rev, 0) - coalesce(s.cogs, 0) as profit
    from products p ${stockJoin}
    order by p.active desc, p.category nulls last, p.name
  `;
}

export async function getProductAdmin(id: number) {
  await requireAdmin();
  const [p] = await sql<{
    id: number; sku: string; name: string; category: string | null; unit: string; unit_cost: number;
    price: number; opening_stock: number; reorder_level: number; active: boolean;
    alt_unit: string | null; alt_factor: number | null; alt_price: number | null; variants: Variant[]; deals: Deal[];
  }[]>`
    select id, sku, name, category, unit, unit_cost, price, opening_stock, reorder_level, active, alt_unit, alt_factor, alt_price, deals,
           ${variantsCol}
    from products p where id = ${id}
  `;
  return p ?? null;
}


export type Adjustment = {
  id: number; date: string; sku: string; product: string; unit: string; qty: number; reason: AdjustReason;
  notes: string | null; created_by: string | null; from_return: string | null;
  /** The stock control that made it, which owns it. */
  from_control: number | null;
  /** Admin only: what the stock that moved was worth at cost (negative = lost). */
  value?: number;
};

export async function getAdjustments(month: string) {
  const user = await requireUser();
  const { from, to } = monthRange(month);
  return sql<Adjustment[]>`
    select a.id, a.date, p.sku, p.name as product, p.unit, a.qty, a.reason, a.notes, u.name as created_by,
           s.order_no as from_return, a.control_id as from_control
           ${user.role === "admin" ? sql`, a.qty * a.unit_cost as value` : sql``}
    from stock_adjustments a
    join products p on p.id = a.product_id
    left join users u on u.id = a.created_by
    left join sales s on s.id = a.sale_id
    where a.date between ${from} and ${to}
    order by a.date desc, a.id desc
  `;
}

/* ── sales ────────────────────────────────────────────────────────── */

/** Per sale: what came in before it was fully paid (deposits). */
const received = sql`(select order_no, sum(amount) as amount from sale_payments group by 1)`;

/**
 * What each not-yet-paid sale still owes: its total minus what came in.
 * One row per order_no; `filter` narrows the sales lines.
 */
const owedSales = (filter = sql`true`) => sql`
  select s.order_no, min(s.customer_id) as customer_id,
         greatest(sum(s.qty * s.unit_price * (1 - s.discount_pct / 100)) - coalesce(max(r.amount), 0), 0) as owed
  from sales s left join ${received} r on r.order_no = s.order_no
  where not s.paid and ${filter}
  group by s.order_no
`;

export type SaleRow = {
  id: number; date: string; order_no: string; customer: string | null; channel: string | null;
  sku: string; product: string; qty: number; unit: string; unit_price: number; discount_pct: number; total: number;
  payment: string | null; paid: boolean; created_by: string | null;
  /** Received so far on the whole sale (same on each of its lines). */
  received: number;
  /** On a credit note's lines: the sale they give back. */
  return_of_no: string | null;
  invoice_no: string | null;
  cogs?: number; profit?: number;
};

export async function getSales(month: string) {
  const user = await requireUser();
  const { from, to } = monthRange(month);
  const admin = user.role === "admin";
  return sql<SaleRow[]>`
    select s.id, s.date, s.order_no, c.name as customer, s.channel, p.sku, ${lineName} as product,
           s.qty, s.unit, s.unit_price, s.discount_pct, s.qty * s.unit_price * (1 - s.discount_pct / 100) as total,
           s.payment, s.paid, u.name as created_by, coalesce(r.amount, 0) as received,
           ro.order_no as return_of_no, i.no as invoice_no
           ${admin ? sql`, s.qty * s.unit_cost as cogs, s.qty * s.unit_price * (1 - s.discount_pct / 100) - s.qty * s.unit_cost as profit` : sql``}
    from sales s
    join products p on p.id = s.product_id
    left join customers c on c.id = s.customer_id
    left join users u on u.id = s.created_by
    left join ${received} r on r.order_no = s.order_no
    left join sales ro on ro.id = s.return_of
    left join invoices i on i.order_no = s.order_no
    where s.date between ${from} and ${to}
    order by s.date desc, s.order_no desc, s.id
  `;
}

/** Sales KPIs for one day (YYYY-MM-DD); today by default. */
export async function getTodaySummary(day = today()) {
  await requireUser();
  const [row] = await sql<{ lines: number; orders: number; total: number; unpaid: number; discount: number }[]>`
    select count(*)::int as lines, count(distinct order_no) filter (where return_of is null)::int as orders,
           coalesce(sum(qty * unit_price * (1 - discount_pct / 100)), 0) as total,
           coalesce(sum(qty * unit_price * discount_pct / 100), 0) as discount,
           (select coalesce(sum(owed), 0) from (${owedSales(sql`s.date = ${day}`)}) o) as unpaid
    from sales where date = ${day}
  `;
  return row;
}

/* ── customers ────────────────────────────────────────────────────── */

export async function getCustomers() {
  await requireUser();
  return sql<{
    id: number; name: string; phone: string | null; city: string | null; type: string | null; notes: string | null;
    lines: number; spent: number; last_order: string | null; unpaid: number;
  }[]>`
    select c.id, c.name, c.phone, c.city, c.type, c.notes,
           count(s.id) filter (where s.return_of is null)::int as lines,
           coalesce(sum(s.qty * s.unit_price * (1 - s.discount_pct / 100)), 0) as spent,
           max(s.date) as last_order,
           coalesce(max(o.owed), 0) as unpaid
    from customers c left join sales s on s.customer_id = c.id
    left join (select customer_id, sum(owed) as owed from (${owedSales()}) x group by 1) o on o.customer_id = c.id
    group by c.id order by c.name
  `;
}

export type SaleLine = {
  id: number; product_id: number; sku: string; product: string; variant: string | null; qty: number; unit: string; alt: boolean;
  unit_price: number; discount_pct: number; total: number;
  /** How much of this line has been given back already, in its own unit. */
  returned: number;
  cogs?: number;
};

export type Sale = {
  no: string; date: string; customer_id: number | null; customer: string | null; phone: string | null;
  ice: string | null; address: string | null; channel: string | null; payment: string | null; paid: boolean;
  created_by: string | null; created_by_id: number | null; created_at: Date;
  lines: SaleLine[]; total: number; received: number; owed: number;
  /** Dirhams haggled off the whole ticket at the till, already inside the lines' discounts. */
  rebate: { subtotal: number; amount: number } | null;
  payments: { id: number; date: string; amount: number; payment: string | null; by: string | null }[];
  /** Credit notes made against this sale. */
  returns: { no: string; date: string; total: number }[];
  /** Set on a credit note: the sale it gives back. */
  return_of_no: string | null;
  /** Set when the sale came from an order to prepare. */
  order: { id: number; no: string } | null;
  invoice: { no: string; date: string; customer_name: string | null; customer_ice: string | null; customer_address: string | null } | null;
};

/** One sale or credit note with everything its page, receipt and invoice need. */
export async function getSale(no: string): Promise<Sale | null> {
  const user = await requireUser();
  const admin = user.role === "admin";
  const lines = await sql<(SaleLine & {
    date: string; customer_id: number | null; channel: string | null; payment: string | null; paid: boolean;
    created_by: string | null; created_by_id: number | null; created_at: Date; return_of_no: string | null;
  })[]>`
    select s.id, s.product_id, p.sku, ${lineName} as product, s.variant, s.qty, s.unit, case when s.variant is null then s.factor <> 1 or s.unit <> p.unit else s.unit <> 'pc' end as alt,
           s.unit_price, s.discount_pct, s.qty * s.unit_price * (1 - s.discount_pct / 100) as total,
           coalesce((select -sum(r.qty) from sales r where r.return_of = s.id), 0) as returned,
           s.date, s.customer_id, s.channel, s.payment, s.paid, u.name as created_by, s.created_by as created_by_id,
           s.created_at, ro.order_no as return_of_no
           ${admin ? sql`, s.qty * s.unit_cost as cogs` : sql``}
    from sales s
    join products p on p.id = s.product_id
    left join users u on u.id = s.created_by
    left join sales ro on ro.id = s.return_of
    where s.order_no = ${no}
    order by s.id
  `;
  if (!lines.length) return null;
  const first = lines[0];

  const [customer, payments, returns, order, invoice, rebate] = await Promise.all([
    first.customer_id
      ? sql<{ name: string; phone: string | null; ice: string | null; address: string | null }[]>`
          select name, phone, ice, address from customers where id = ${first.customer_id}`.then((r) => r[0])
      : null,
    sql<Sale["payments"]>`
      select sp.id, sp.date, sp.amount, sp.payment, u.name as by
      from sale_payments sp left join users u on u.id = sp.created_by
      where sp.order_no = ${no} order by sp.date, sp.id
    `,
    sql<Sale["returns"]>`
      select r.order_no as no, min(r.date) as date, sum(r.qty * r.unit_price * (1 - r.discount_pct / 100)) as total
      from sales r join sales s on s.id = r.return_of
      where s.order_no = ${no} group by r.order_no order by 2, 1
    `,
    sql<{ id: number; no: string }[]>`select id, no from orders where sale_no = ${no}`.then((r) => r[0] ?? null),
    sql<NonNullable<Sale["invoice"]>[]>`
      select no, date, customer_name, customer_ice, customer_address from invoices where order_no = ${no}
    `.then((r) => r[0] ?? null),
    sql<{ subtotal: number; amount: number }[]>`
      select (detail->>'subtotal')::float8 as subtotal, (detail->>'amount')::float8 as amount
      from audit_log where action = 'sale_discounted' and ref = ${no} order by id desc limit 1
    `.then((r) => r[0] ?? null),
  ]);

  const total = lines.reduce((s, l) => s + l.total, 0);
  const received = payments.reduce((s, p) => s + p.amount, 0);
  const paid = lines.every((l) => l.paid);
  return {
    no, date: first.date, customer_id: first.customer_id, customer: customer?.name ?? null, phone: customer?.phone ?? null,
    ice: customer?.ice ?? null, address: customer?.address ?? null, channel: first.channel, payment: first.payment, paid,
    created_by: first.created_by, created_by_id: first.created_by_id, created_at: first.created_at,
    lines: lines.map(({ id, product_id, sku, product, variant, qty, unit, alt, unit_price, discount_pct, total, returned, cogs }) =>
      ({ id, product_id, sku, product, variant, qty, unit, alt, unit_price, discount_pct, total, returned, ...(admin ? { cogs } : {}) })),
    total, received, owed: paid ? 0 : Math.max(total - received, 0),
    payments, returns, return_of_no: first.return_of_no, order, invoice, rebate,
  };
}

/** A customer, with every sale they made (newest first) and what each still owes. */
export async function getCustomer(id: number) {
  await requireUser();
  const [c] = await sql<{
    id: number; name: string; phone: string | null; city: string | null; type: string | null; notes: string | null;
    ice: string | null; address: string | null;
  }[]>`select id, name, phone, city, type, notes, ice, address from customers where id = ${id}`;
  if (!c) return null;
  const sales = await sql<{ no: string; date: string; total: number; paid: boolean; owed: number; is_return: boolean; items: string }[]>`
    select s.order_no as no, min(s.date) as date, sum(s.qty * s.unit_price * (1 - s.discount_pct / 100)) as total,
           bool_and(s.paid) as paid, coalesce(max(o.owed), 0) as owed, bool_or(s.return_of is not null) as is_return,
           string_agg(${lineName}, ', ' order by s.id) as items
    from sales s
    join products p on p.id = s.product_id
    left join (${owedSales(sql`s.customer_id = ${id}`)}) o on o.order_no = s.order_no
    where s.customer_id = ${id}
    group by s.order_no order by 2 desc, 1 desc
  `;
  return { ...c, sales };
}

/** Every active product with its price, cost and this customer's discount (% of the price, 0 = none). */
export async function getCustomerDiscounts(customerId: number) {
  await requireAdmin();
  return sql<{ id: number; sku: string; name: string; unit: string; price: number; unit_cost: number; pct: number }[]>`
    select p.id, p.sku, p.name, p.unit, p.price, p.unit_cost, coalesce(d.pct, 0) as pct
    from products p left join customer_discounts d on d.product_id = p.id and d.customer_id = ${customerId}
    where p.active
    order by p.category nulls last, p.name
  `;
}

/** All customers' discounts, for the till: customer id → product id → %. */
export async function getDiscountsByCustomer() {
  await requireUser();
  const rows = await sql<{ customer_id: number; product_id: number; pct: number }[]>`select customer_id, product_id, pct from customer_discounts`;
  const out: Record<number, Record<number, number>> = {};
  for (const r of rows) (out[r.customer_id] ??= {})[r.product_id] = r.pct;
  return out;
}

/* ── orders to prepare ────────────────────────────────────────────── */

export const orderStatuses = ["new", "preparing", "ready", "out", "delivered", "cancelled"] as const;
export type OrderStatus = (typeof orderStatuses)[number];
export const openStatuses: readonly OrderStatus[] = ["new", "preparing", "ready", "out"];

export type OrderLine = {
  productId: number; product: string; variant: string | null; unit: string; qty: number; alt: boolean; unitPrice: number; discount: number;
};

export type Order = {
  id: number; no: string; customer_name: string; phone: string | null; channel: string | null;
  fulfilment: "delivery" | "pickup"; due_date: string; due_time: string | null;
  address: string | null; city: string | null; items: string | null; notes: string | null;
  lines: OrderLine[]; total: number; deposit: number; payment: string | null; paid: boolean;
  status: OrderStatus; sale_no: string | null; sale_date: string | null; created_by: string | null;
};

// Lines come back as JSON, so their numbers are plain floats; fine at these amounts.
const orderCols = sql`
  o.id, o.no, o.customer_name, o.phone, o.channel, o.fulfilment, o.due_date, o.due_time,
  o.address, o.city, o.items, o.notes, o.deposit, o.payment, o.paid, o.status, o.sale_no, u.name as created_by,
  coalesce(l.lines, '[]') as lines, coalesce(l.total, 0) as total,
  (select min(s.date) from sales s where s.order_no = o.sale_no) as sale_date
`;
const orderJoins = sql`
  left join users u on u.id = o.created_by
  left join lateral (
    select json_agg(json_build_object(
             'productId', p.id, 'product', p.name || coalesce(' · ' || ol.variant, ''), 'variant', ol.variant, 'unit', case when ol.variant is not null and ol.alt then p.unit when ol.variant is not null then 'pc' when ol.alt then p.alt_unit else p.unit end,
             'qty', ol.qty, 'alt', ol.alt, 'unitPrice', ol.unit_price, 'discount', ol.discount_pct
           ) order by ol.position, ol.id) as lines,
           sum(ol.qty * ol.unit_price * (1 - ol.discount_pct / 100)) as total
    from order_lines ol join products p on p.id = ol.product_id
    where ol.order_id = o.id
  ) l on true
`;

/** Everything not yet delivered or cancelled, soonest first. */
export async function getOpenOrders() {
  await requireUser();
  return sql<Order[]>`
    select ${orderCols} from orders o ${orderJoins}
    where o.status in ${sql(openStatuses)}
    order by o.due_date, o.due_time nulls last, o.id
  `;
}

/** Open orders due today or already late — the sidebar's badge. */
export async function getDueOrderCount() {
  await requireUser();
  const [{ n }] = await sql<{ n: number }[]>`
    select count(*)::int as n from orders
    where status in ${sql(openStatuses)} and due_date <= ${today()}
  `;
  return n;
}

/** Delivered and cancelled orders that were due in a month, latest first. */
export async function getClosedOrders(month: string) {
  await requireUser();
  const { from, to } = monthRange(month);
  return sql<Order[]>`
    select ${orderCols} from orders o ${orderJoins}
    where o.status in ('delivered', 'cancelled') and o.due_date between ${from} and ${to}
    order by o.due_date desc, o.due_time desc nulls last, o.id desc
  `;
}

export async function getOrder(id: number) {
  await requireUser();
  const [o] = await sql<Order[]>`
    select ${orderCols} from orders o ${orderJoins} where o.id = ${id}
  `;
  return o ?? null;
}

/* ── admin: purchases, expenses ───────────────────────────────────── */

export type PurchaseLine = { productId: number; product: string; sku: string; unit: string; qty: number; unitCost: number };
export type Purchase = {
  id: number; date: string; supplier: string | null; ref: string | null; paid: boolean;
  notes: string | null; total: number; lines: PurchaseLine[];
};

const purchaseCols = sql`
  pu.id, pu.date, pu.supplier, pu.ref, pu.paid, pu.notes,
  (select coalesce(sum(l.qty * l.unit_cost), 0) from purchase_lines l where l.purchase_id = pu.id) as total,
  (select coalesce(json_agg(json_build_object(
            'productId', p.id, 'product', p.name, 'sku', p.sku, 'unit', p.unit, 'qty', l.qty, 'unitCost', l.unit_cost
          ) order by l.position, l.id), '[]')
     from purchase_lines l join products p on p.id = l.product_id where l.purchase_id = pu.id) as lines
`;

export async function getPurchases(month: string) {
  await requireAdmin();
  const { from, to } = monthRange(month);
  return sql<Purchase[]>`
    select ${purchaseCols} from purchases pu
    where pu.date between ${from} and ${to}
    order by pu.date desc, pu.id desc
  `;
}

export async function getPurchase(id: number) {
  await requireAdmin();
  if (!Number.isInteger(id) || id <= 0) return null;
  const [pu] = await sql<Purchase[]>`select ${purchaseCols} from purchases pu where pu.id = ${id}`;
  return pu ?? null;
}

export async function getSuppliers() {
  await requireAdmin();
  const rows = await sql<{ supplier: string }[]>`select distinct supplier from purchases where supplier is not null order by 1`;
  return rows.map((r) => r.supplier);
}

export async function getExpenses(month: string) {
  await requireAdmin();
  const { from, to } = monthRange(month);
  return sql<{
    id: number; date: string; category: string; description: string | null;
    amount: number; payment: string | null; notes: string | null;
  }[]>`
    select id, date, category, description, amount, payment, notes
    from expenses where date between ${from} and ${to}
    order by date desc, id desc
  `;
}

/* ── admin: charges & break-even ──────────────────────────────────── */

export async function getCharges() {
  await requireAdmin();
  return sql<Charge[]>`
    select id, name, kind, amount, period, rate, expense_category, start_month, end_month, notes, active
    from charges order by active desc, kind, coalesce(amount, 0) desc, rate desc nulls last, name
  `;
}

/**
 * The amounts of the monthly charges for the months `from`–`to` (YYYY-MM):
 * typed in, or summed from the expenses of the linked category.
 */
export async function getChargeMonths(from: string, to: string) {
  await requireAdmin();
  return sql<ChargeMonth[]>`
    select m.charge_id, m.month, m.amount
    from charge_months m join charges c on c.id = m.charge_id
    where c.kind = 'monthly' and c.expense_category is null and m.month between ${from} and ${to}
    union all
    select c.id, to_char(e.date, 'YYYY-MM'), sum(e.amount)
    from charges c join expenses e on e.category = c.expense_category
    where c.kind = 'monthly' and e.date between ${monthRange(from).from} and ${monthRange(to).to}
    group by 1, 2
  `;
}

/** Revenue and cost of goods of the sales typed in, month by month, for the months `from`–`to` (YYYY-MM). */
export async function getMonthlySales(from: string, to: string) {
  await requireAdmin();
  return sql<{ month: string; revenue: number; cogs: number }[]>`
    select to_char(date, 'YYYY-MM') as month,
           sum(qty * unit_price * (1 - discount_pct / 100)) as revenue, sum(qty * unit_cost) as cogs
    from sales where date between ${monthRange(from).from} and ${monthRange(to).to}
    group by 1 order by 1
  `;
}

/** Revenue of the sales typed in, day by day. */
export async function getDailyRevenue(from: string, to: string) {
  await requireAdmin();
  return sql<{ date: string; revenue: number }[]>`
    select date, sum(qty * unit_price * (1 - discount_pct / 100)) as revenue
    from sales where date between ${from} and ${to} group by 1 order by 1
  `;
}

/**
 * What the staff cost each month `from`–`to` (YYYY-MM): for each employee,
 * what was paid for that month (salary, advances, bonuses) when anything
 * was, else their monthly salary if they were working then.
 */
export async function getStaffByMonth(from: string, to: string) {
  await requireAdmin();
  return sql<{ month: string; amount: number; paid: number }[]>`
    with m as (
      select to_char(d, 'YYYY-MM') as month, (d + interval '1 month - 1 day')::date as last
      from generate_series(${monthRange(from).from}::date, ${monthRange(to).from}::date, interval '1 month') d
    ),
    p as (select employee_id, period, sum(amount) as amount from payroll where period between ${from} and ${to} group by 1, 2)
    select m.month,
           coalesce(sum(case when p.amount is not null then p.amount
                             when e.active and (e.start_date is null or e.start_date <= m.last) then e.monthly_salary
                             else 0 end), 0) as amount,
           coalesce(sum(p.amount), 0) as paid
    from m cross join employees e left join p on p.employee_id = e.id and p.period = m.month
    group by m.month order by 1
  `;
}

/** What the active staff cost each month, from their monthly salary. */
export async function getStaffMonthly() {
  await requireAdmin();
  const [r] = await sql<{ amount: number; n: number }[]>`
    select coalesce(sum(monthly_salary), 0) as amount, count(*)::int as n from employees where active
  `;
  return r;
}

export type MarginProduct = {
  id: number; name: string; unit: string; category: string | null; active: boolean;
  price: number; unit_cost: number;
  alt_unit: string | null; alt_factor: number | null; alt_price: number | null;
  variants: Variant[];
  /** Sales typed in between the two dates. */
  revenue: number; cogs: number; sold: number;
};

/**
 * Every active product (and any product sold in the range) with its catalog
 * price and cost, and what the sales typed in between `from` and `to` brought.
 */
export async function getMarginProducts(from: string, to: string) {
  await requireAdmin();
  return sql<MarginProduct[]>`
    select p.id, p.name, p.unit, p.category, p.active, p.price, p.unit_cost, p.alt_unit, p.alt_factor, p.alt_price, ${variantsCol},
           coalesce(s.revenue, 0) as revenue, coalesce(s.cogs, 0) as cogs, coalesce(s.sold, 0) as sold
    from products p
    left join (
      select product_id, sum(qty * unit_price * (1 - discount_pct / 100)) as revenue,
             sum(qty * unit_cost) as cogs, sum(qty * factor) as sold
      from sales where date between ${from} and ${to} group by 1
    ) s on s.product_id = p.id
    where p.active or s.product_id is not null
    order by coalesce(s.revenue, 0) desc, p.name
  `;
}

/** Revenue of the sales typed in between two dates. */
export async function getSalesRevenue(from: string, to: string) {
  await requireAdmin();
  const [r] = await sql<{ revenue: number }[]>`
    select coalesce(sum(qty * unit_price * (1 - discount_pct / 100)), 0) as revenue
    from sales where date between ${from} and ${to}
  `;
  return r.revenue;
}

/* ── admin: packaging ─────────────────────────────────────────────── */

export async function getPackagingItems() {
  await requireAdmin();
  return sql<PackagingItem[]>`
    select id, name, unit, unit_cost, active, notes from packaging_items order by active desc, name
  `;
}

/**
 * Every active packaging item (and any other delivered or counted that
 * month), with the month's counts and deliveries, and the previous month's
 * closing count and average cost to start from.
 */
export async function getPackagingMonth(month: string) {
  await requireAdmin();
  const { from, to } = monthRange(month);
  const prev = monthRange(shiftMonth(month, -1));
  return sql<PackagingMonthRow[]>`
    with r as (
      select item_id, sum(qty) as q, sum(qty * unit_cost) as v
      from packaging_receipts where date between ${from} and ${to} group by 1
    ),
    pr as (
      select item_id, sum(qty) as q, sum(qty * unit_cost) as v
      from packaging_receipts where date between ${prev.from} and ${prev.to} group by 1
    )
    select i.id, i.name, i.unit, i.unit_cost, i.active,
           c.opening_qty, c.opening_cost, c.closing_qty,
           coalesce(r.q, 0) as received_qty, coalesce(r.v, 0) as received_value,
           pc.closing_qty as prev_closing,
           case when coalesce(pc.opening_qty, 0) + coalesce(pr.q, 0) > 0
                then (coalesce(pc.opening_qty, 0) * coalesce(pc.opening_cost, i.unit_cost) + coalesce(pr.v, 0))
                     / (coalesce(pc.opening_qty, 0) + coalesce(pr.q, 0)) end as prev_avg
    from packaging_items i
    left join r on r.item_id = i.id
    left join pr on pr.item_id = i.id
    left join packaging_counts c on c.item_id = i.id and c.month = ${from}
    left join packaging_counts pc on pc.item_id = i.id and pc.month = ${prev.from}
    where i.active or r.item_id is not null or c.id is not null
    order by i.active desc, i.name
  `;
}

export type PackagingReceipt = {
  id: number; date: string; item_id: number; name: string; unit: string;
  qty: number; unit_cost: number; supplier: string | null; notes: string | null;
};

export async function getPackagingReceipts(month: string) {
  await requireAdmin();
  const { from, to } = monthRange(month);
  return sql<PackagingReceipt[]>`
    select r.id, r.date, r.item_id, i.name, i.unit, r.qty, r.unit_cost, r.supplier, r.notes
    from packaging_receipts r join packaging_items i on i.id = r.item_id
    where r.date between ${from} and ${to} order by r.date desc, r.id desc
  `;
}

export async function getPackagingSuppliers() {
  await requireAdmin();
  const rows = await sql<{ supplier: string }[]>`
    select supplier from packaging_receipts where supplier is not null
    union select supplier from purchases where supplier is not null order by 1
  `;
  return rows.map((r) => r.supplier);
}

/**
 * The value of packaging used each month, from the items counted at both
 * ends of it (opening + deliveries − closing, at the month's average cost).
 */
export async function getPackagingMonths() {
  await requireAdmin();
  return sql<PackagingMonth[]>`
    with l as (
      select c.month, c.opening_qty, c.closing_qty, coalesce(r.q, 0) as q,
             case when c.opening_qty + coalesce(r.q, 0) > 0
                  then (c.opening_qty * coalesce(c.opening_cost, i.unit_cost) + coalesce(r.v, 0)) / (c.opening_qty + coalesce(r.q, 0))
                  else i.unit_cost end as avg
      from packaging_counts c
      join packaging_items i on i.id = c.item_id
      left join lateral (
        select sum(qty) as q, sum(qty * unit_cost) as v from packaging_receipts
        where item_id = c.item_id and date >= c.month and date < c.month + interval '1 month'
      ) r on true
      where c.opening_qty is not null and c.closing_qty is not null
    )
    select to_char(month, 'YYYY-MM') as month,
           sum((opening_qty + q - closing_qty) * avg) as used,
           sum(closing_qty * avg) as closing,
           count(*)::int as items
    from l group by month order by month
  `;
}

/* ── admin: payroll ───────────────────────────────────────────────── */

export type Employee = {
  id: number; name: string; position: string | null; phone: string | null; monthly_salary: number;
  start_date: string | null; active: boolean; notes: string | null;
  user_id: number | null; login: string | null;
};

export async function getEmployees() {
  await requireAdmin();
  return sql<Employee[]>`
    select e.id, e.name, e.position, e.phone, e.monthly_salary, e.start_date, e.active, e.notes,
           e.user_id, u.email as login
    from employees e left join users u on u.id = e.user_id
    order by e.active desc, e.name
  `;
}

/** Per employee for one month: salary due, what was paid, what is left. */
export async function getPayrollMonth(period: string) {
  await requireAdmin();
  const summary = await sql<{
    id: number; name: string; position: string | null; monthly_salary: number;
    salary: number; advance: number; bonus: number;
  }[]>`
    select e.id, e.name, e.position, e.monthly_salary,
           coalesce(sum(p.amount) filter (where p.kind = 'salary'), 0) as salary,
           coalesce(sum(p.amount) filter (where p.kind = 'advance'), 0) as advance,
           coalesce(sum(p.amount) filter (where p.kind = 'bonus'), 0) as bonus
    from employees e left join payroll p on p.employee_id = e.id and p.period = ${period}
    where e.active or p.id is not null
    group by e.id order by e.name
  `;
  const payments = await sql<{
    id: number; date: string; employee: string; kind: string; amount: number; notes: string | null;
  }[]>`
    select p.id, p.date, e.name as employee, p.kind, p.amount, p.notes
    from payroll p join employees e on e.id = p.employee_id
    where p.period = ${period}
    order by p.date desc, p.id desc
  `;
  return { summary, payments };
}

/* ── admin: cash & bank ───────────────────────────────────────────── */

/**
 * The till, day by day between two dates: cash that came in, and what was
 * counted at closing where a count was saved.
 */
export async function cashDays(from: string, to: string) {
  await requireAdmin();
  return cashDaysUnchecked(from, to);
}

/**
 * The float in the till when a day opens: what was left at the previous close,
 * else the standard float (setting), else 0. `day` is a date value or column.
 */
export const openingFloat = (day: string | ReturnType<typeof sql>) => sql`coalesce(
  (select p.float_left from cash_counts p where p.date < ${day} order by p.date desc limit 1),
  (select value::numeric from settings where key = 'standard_float'),
  0)`;

/** cashDays without the access check: for the weekly email, whose caller checks first. */
export async function cashDaysUnchecked(from: string, to: string) {
  // Cash that came in per day: sales paid in one go (refunds net out as
  // negative lines), plus deposits and payments on account on the day they
  // were received. A sale paid in several goes counts only through its payments.
  // expected = opening float + cash sales − till expenses; gap = counted − expected.
  return sql<{
    date: string; cash_sales: number; counted: number | null; count_id: number | null; notes: string | null;
    opening: number; till_out: number; expected: number; gap: number | null; float_left: number | null;
    /** Who took that cash in, most first. */
    by: { name: string | null; amount: number }[] | null;
  }[]>`
    with c as (
      select s.date, s.created_by, s.qty * s.unit_price * (1 - s.discount_pct / 100) as amount
      from sales s
      where s.date between ${from} and ${to} and s.payment = 'Cash' and s.paid
        and not exists (select 1 from sale_payments sp where sp.order_no = s.order_no)
      union all
      select date, created_by, amount from sale_payments where date between ${from} and ${to} and payment = 'Cash'
    ),
    d as (
      select date from c
      union select date from cash_counts where date between ${from} and ${to}
      union select date from till_expenses where date between ${from} and ${to}
    ),
    x as (
      select d.date, coalesce((select sum(amount) from c where c.date = d.date), 0) as cash_sales,
             coalesce((select sum(amount) from till_expenses te where te.date = d.date), 0) as till_out,
             coalesce(cc.opening, ${openingFloat(sql`d.date`)}) as opening,
             cc.counted, cc.id as count_id, cc.notes, cc.float_left,
             (select json_agg(json_build_object('name', u.name, 'amount', round(b.amount, 2)) order by b.amount desc)
                from (select created_by, sum(amount) as amount from c where c.date = d.date group by 1) b
                left join users u on u.id = b.created_by) as by
      from d left join cash_counts cc on cc.date = d.date
    )
    select *, round(opening + cash_sales - till_out, 2) as expected,
           round(counted - (opening + cash_sales - till_out), 2) as gap
    from x
    order by date desc
  `;
}

type TillExpense = { id: number; date: string; amount: number; description: string; by: string | null };
const tillExpenses = (from: string, to: string) => sql<TillExpense[]>`
  select t.id, t.date, t.amount, t.description, u.name as by
  from till_expenses t left join users u on u.id = t.created_by
  where t.date between ${from} and ${to} order by t.date desc, t.id desc
`;

/** The till: today's till expenses, and the float the day opened with (the default to leave for tomorrow). */
export async function getTillDay() {
  await requireUser();
  const day = today();
  const [expenses, [{ opening }]] = await Promise.all([
    tillExpenses(day, day),
    sql<{ opening: number }[]>`select coalesce((select opening from cash_counts where date = ${day}), ${openingFloat(day)}) as opening`,
  ]);
  return { expenses, opening };
}

/** Admin: the month's till expenses, for the Expenses page. */
export async function getTillExpenses(month: string) {
  await requireAdmin();
  const { from, to } = monthRange(month);
  return tillExpenses(from, to);
}

export async function getCash(month: string) {
  await requireAdmin();
  const { from, to } = monthRange(month);
  const movements = await sql<{
    id: number; date: string; account: "cash" | "bank"; direction: "in" | "out";
    category: string; amount: number; notes: string | null;
  }[]>`
    select id, date, account, direction, category, amount, notes
    from cash_movements where date between ${from} and ${to}
    order by date desc, id desc
  `;
  const [days, [standard]] = await Promise.all([
    cashDays(from, to),
    sql<{ value: string }[]>`select value from settings where key = 'standard_float'`,
  ]);
  return { movements, days, standardFloat: standard ? Number(standard.value) : null };
}

/* ── admin: what needs the manager ────────────────────────────────── */

/**
 * The Today page's "to deal with" list, in one round trip: orders past their
 * day, customers who owe for over a month, deliveries not paid, and the last
 * week's till (days not counted, days short).
 */
export async function getAttention() {
  await requireAdmin();
  return attentionUnchecked();
}

/** getAttention without the access check: for the weekly email, whose caller checks first. */
export async function attentionUnchecked() {
  const now = today();
  const [[r], till] = await Promise.all([
    sql<{ late: number; debtors: number; old_debt: number; unpaid_purchases: number; unpaid_purchases_total: number }[]>`
      select
        (select count(*)::int from orders where status in ${sql(openStatuses)} and due_date < ${now}) as late,
        (select count(distinct customer_id)::int from (${owedSales(sql`s.date < ${now}::date - 30`)}) o where owed > 0.005) as debtors,
        (select coalesce(sum(owed), 0) from (${owedSales(sql`s.date < ${now}::date - 30`)}) o) as old_debt,
        (select count(*)::int from purchases where not paid) as unpaid_purchases,
        (select coalesce(sum(l.qty * l.unit_cost), 0) from purchases pu join purchase_lines l on l.purchase_id = pu.id where not pu.paid)
          as unpaid_purchases_total
    `,
    // The last 7 days before today: today's till isn't closed yet.
    cashDaysUnchecked(new Date(Date.parse(now) - 7 * 86_400_000).toISOString().slice(0, 10), new Date(Date.parse(now) - 86_400_000).toISOString().slice(0, 10)),
  ]);
  const uncounted = till.filter((d) => d.counted == null && d.cash_sales > 0);
  const short = till.filter((d) => d.gap != null && d.gap < -0.005);
  return {
    ...r,
    uncounted: uncounted.map((d) => d.date),
    short: { days: short.length, amount: short.reduce((s, d) => s + d.gap!, 0) },
  };
}

/* ── admin: restocking ────────────────────────────────────────────── */

/** Active products with their stock now and what left in sales over the last `days` days (returns net out). */
export async function getRestockRows(days: number) {
  await requireAdmin();
  return sql<{
    id: number; sku: string; name: string; unit: string; unit_cost: number; reorder_level: number;
    in_stock: number; sold: number; last_sale: string | null;
  }[]>`
    select p.id, p.sku, p.name, p.unit, p.unit_cost, p.reorder_level, ${inStock} as in_stock,
           coalesce((select sum(x.qty * x.factor) from sales x where x.product_id = p.id and x.date > ${today()}::date - ${days}::int), 0) as sold,
           (select max(x.date) from sales x where x.product_id = p.id and x.return_of is null) as last_sale
    from products p ${stockJoin}
    where p.active
    order by p.category nulls last, p.name
  `;
}

/**
 * A year's (or one month's) sales by hour of the day and by day of the week. The hour comes
 * from when the sale was keyed in, so only sales keyed in on their own day count there.
 */
export async function getSalesTiming(year: number, month?: number) {
  await requireAdmin();
  const { from, to } = month ? monthRange(`${year}-${String(month).padStart(2, "0")}`) : { from: `${year}-01-01`, to: `${year}-12-31` };
  const local = sql`(s.created_at at time zone 'Africa/Casablanca')`;
  const net = sql`s.qty * s.unit_price * (1 - s.discount_pct / 100)`;
  const [byHour, byWeekday] = await Promise.all([
    sql<{ h: number; amount: number; tickets: number }[]>`
      select extract(hour from ${local})::int as h, sum(${net}) as amount, count(distinct s.order_no)::int as tickets
      from sales s where s.date between ${from} and ${to} and s.return_of is null and ${local}::date = s.date
      group by 1 order by 1
    `,
    sql<{ d: number; amount: number; tickets: number }[]>`
      select extract(isodow from s.date)::int as d, sum(${net}) as amount, count(distinct s.order_no)::int as tickets
      from sales s where s.date between ${from} and ${to} and s.return_of is null
      group by 1 order by 1
    `,
  ]);
  return { byHour, byWeekday };
}

/* ── admin: sales totals, staff, target, weekly email ─────────────── */

/** Till sales between two dates (returns net out): revenue, cost of goods, number of sales. */
export async function getSalesTotals(from: string, to: string) {
  await requireAdmin();
  return salesTotalsUnchecked(from, to);
}

export async function salesTotalsUnchecked(from: string, to: string) {
  const [r] = await sql<{ revenue: number; cogs: number; tickets: number }[]>`
    select coalesce(sum(qty * unit_price * (1 - discount_pct / 100)), 0) as revenue, coalesce(sum(qty * unit_cost), 0) as cogs,
           count(distinct order_no) filter (where return_of is null)::int as tickets
    from sales where date between ${from} and ${to}
  `;
  return r;
}

/** Who sold what between two dates: by the user who keyed the sale in; returns count against whoever made them. */
export async function getStaffSales(from: string, to: string) {
  await requireAdmin();
  return sql<{ id: number | null; name: string | null; tickets: number; revenue: number; returns: number; on_credit: number }[]>`
    select u.id, u.name,
           count(distinct s.order_no) filter (where s.return_of is null)::int as tickets,
           coalesce(sum(s.qty * s.unit_price * (1 - s.discount_pct / 100)) filter (where s.return_of is null), 0) as revenue,
           coalesce(-sum(s.qty * s.unit_price * (1 - s.discount_pct / 100)) filter (where s.return_of is not null), 0) as returns,
           count(distinct s.order_no) filter (where s.return_of is null and not s.paid)::int as on_credit
    from sales s left join users u on u.id = s.created_by
    where s.date between ${from} and ${to}
    group by u.id, u.name
    order by revenue desc
  `;
}

/** The monthly revenue target set in Settings, or null when none is set. */
export async function getMonthlyTarget() {
  await requireAdmin();
  return monthlyTargetUnchecked();
}

export async function monthlyTargetUnchecked() {
  const [r] = await sql<{ value: string }[]>`select value from settings where key = 'monthly_target'`;
  const n = Number(r?.value);
  return n > 0 ? n : null;
}

/**
 * What the weekly email needs beyond the totals and the "to deal with" list.
 * No access check: only the weekly-report route (secret) and an admin action call it.
 */
export async function weekDetailsUnchecked(from: string, to: string) {
  const [top, [costs], [r]] = await Promise.all([
    sql<{ name: string; revenue: number }[]>`
      select p.name, sum(s.qty * s.unit_price * (1 - s.discount_pct / 100)) as revenue
      from sales s join products p on p.id = s.product_id
      where s.date between ${from} and ${to}
      group by p.id, p.name order by revenue desc limit 5
    `,
    sql<{ expenses: number; payroll: number }[]>`
      select (select coalesce(sum(amount), 0) from expenses where date between ${from} and ${to}) as expenses,
             (select coalesce(sum(amount), 0) from payroll where date between ${from} and ${to}) as payroll
    `,
    sql<{ owed: number; low: number }[]>`
      select (select coalesce(sum(owed), 0) from (${owedSales()}) o) as owed,
             (select count(*)::int from products p ${stockJoin} where p.active and ${inStock} <= p.reorder_level) as low
    `,
  ]);
  return { top, ...costs, ...r };
}

/** Active admins: who gets the weekly email, each in their own language. */
export async function adminRecipientsUnchecked() {
  return sql<{ email: string; name: string; lang: string }[]>`select email, name, lang from users where role = 'admin' and active and email like '%@%' order by id`;
}

/* ── admin: audit log ─────────────────────────────────────────────── */

export async function getAuditLog(month: string) {
  await requireAdmin();
  const { from, to } = monthRange(month);
  return sql<{ id: number; at: string; user: string | null; action: string; ref: string | null; detail: Record<string, unknown> }[]>`
    select a.id, to_char(a.at at time zone 'Africa/Casablanca', 'YYYY-MM-DD HH24:MI') as at, u.name as user, a.action, a.ref, a.detail
    from audit_log a left join users u on u.id = a.user_id
    where (a.at at time zone 'Africa/Casablanca')::date between ${from} and ${to}
    order by a.at desc, a.id desc
  `;
}

/* ── admin: dashboard ─────────────────────────────────────────────── */

/** The year's month-by-month figures; the breakdowns cover the whole year, or one month (1–12) when given. */
export async function getDashboard(year: number, month?: number) {
  await requireAdmin();
  const yearFrom = `${year}-01-01`;
  const yearTo = `${year}-12-31`;
  const { from, to } = month ? monthRange(`${year}-${String(month).padStart(2, "0")}`) : { from: yearFrom, to: yearTo };

  const months = await sql<{ m: number; revenue: number; cogs: number; items: number; expenses: number; payroll: number; losses: number }[]>`
    with m as (select generate_series(1, 12) as m),
    s as (select extract(month from date)::int as m,
                 sum(qty * unit_price * (1 - discount_pct / 100)) as revenue,
                 sum(qty * unit_cost) as cogs, sum(qty) as items
          from sales where date between ${yearFrom} and ${yearTo} group by 1),
    e as (select extract(month from date)::int as m, sum(amount) as amount
          from expenses where date between ${yearFrom} and ${yearTo} group by 1),
    p as (select extract(month from date)::int as m, sum(amount) as amount
          from payroll where date between ${yearFrom} and ${yearTo} group by 1),
    -- Stock lost (or found, on a count) at its cost: positive = a loss.
    a as (select extract(month from date)::int as m, -sum(qty * unit_cost) as amount
          from stock_adjustments where date between ${yearFrom} and ${yearTo} group by 1)
    select m.m, coalesce(s.revenue, 0) as revenue, coalesce(s.cogs, 0) as cogs, coalesce(s.items, 0) as items,
           coalesce(e.amount, 0) as expenses, coalesce(p.amount, 0) as payroll, coalesce(a.amount, 0) as losses
    from m left join s using (m) left join e using (m) left join p using (m) left join a using (m)
    order by m.m
  `;

  const byChannel = await sql<{ label: string; amount: number }[]>`
    select coalesce(channel, '—') as label, sum(qty * unit_price * (1 - discount_pct / 100)) as amount
    from sales where date between ${from} and ${to} group by 1 order by 2 desc
  `;
  const byCategory = await sql<{ label: string; amount: number }[]>`
    select coalesce(p.category, '—') as label, sum(s.qty * s.unit_price * (1 - s.discount_pct / 100)) as amount
    from sales s join products p on p.id = s.product_id
    where s.date between ${from} and ${to} group by 1 order by 2 desc
  `;
  const byExpense = await sql<{ label: string; amount: number }[]>`
    select category as label, sum(amount) as amount
    from expenses where date between ${from} and ${to} group by 1 order by 2 desc
  `;
  // qty is in the stock unit, so kg and single pieces add up.
  const topProducts = await sql<{ label: string; unit: string; revenue: number; profit: number; qty: number }[]>`
    select p.name as label, p.unit, sum(s.qty * s.unit_price * (1 - s.discount_pct / 100)) as revenue,
           sum(s.qty * s.unit_price * (1 - s.discount_pct / 100) - s.qty * s.unit_cost) as profit, sum(s.qty * s.factor) as qty
    from sales s join products p on p.id = s.product_id
    where s.date between ${from} and ${to} group by p.id order by 2 desc limit 8
  `;

  // "Right now" figures, independent of the year.
  const [now] = await sql<{ stock_value: number; to_reorder: number; customers_owe: number; owe_suppliers: number }[]>`
    select
      (select coalesce(sum(greatest(${inStock}, 0) * p.unit_cost), 0)
         from products p ${stockJoin}) as stock_value,
      (select count(*)::int from products p ${stockJoin}
         where p.active and ${inStock} <= p.reorder_level) as to_reorder,
      (select coalesce(sum(owed), 0) from (${owedSales()}) o) as customers_owe,
      (select coalesce(sum(l.qty * l.unit_cost), 0) from purchase_lines l join purchases pu on pu.id = l.purchase_id
         where not pu.paid) as owe_suppliers
  `;

  const years = await sql<{ y: number }[]>`
    select distinct extract(year from date)::int as y from sales
    union select extract(year from now())::int order by 1 desc
  `;

  return { months, byChannel, byCategory, byExpense, topProducts, now, years: years.map((r) => r.y) };
}

/* ── admin: users ─────────────────────────────────────────────────── */

export async function getUsers() {
  await requireAdmin();
  return sql<{ id: number; name: string; email: string; role: "admin" | "staff"; lang: Lang; active: boolean; created_at: Date; employee: string | null }[]>`
    select u.id, u.name, u.email, u.role, u.lang, u.active, u.created_at, e.name as employee
    from users u left join employees e on e.user_id = u.id
    order by u.active desc, u.role, u.name
  `;
}

/* ── business details ─────────────────────────────────────────────── */

export const businessKeys = [
  "business_name", "legal_name", "address", "city", "phone", "email",
  "ice", "if_no", "rc", "patente", "cnss", "vat_rate", "receipt_footer", "invoice_footer",
] as const;
export type BusinessKey = (typeof businessKeys)[number];
export type Business = Record<BusinessKey, string>;

/** Printed on receipts and invoices, so staff read them too; nothing here is private. */
export async function getBusiness(): Promise<Business> {
  await requireUser();
  const rows = await sql<{ key: string; value: string }[]>`select key, value from settings`;
  const out = Object.fromEntries(businessKeys.map((k) => [k, ""])) as Business;
  for (const r of rows) if ((businessKeys as readonly string[]).includes(r.key)) out[r.key as BusinessKey] = r.value;
  return out;
}

/* ── period report ────────────────────────────────────────────────── */

export type PeriodRow = {
  id: number; sku: string; name: string; category: string | null; unit: string;
  price: number; unit_cost: number;
  /** Stock-unit quantity delivered by suppliers between the two dates. */
  delivered: number;
  start_qty: number | null; end_qty: number | null;
  /** End count of the latest earlier period that ended before `from`: a starting point. */
  prev_end: number | null;
};

/**
 * Every active product (and any inactive one delivered or counted in the
 * period), with the deliveries between `from` and `to` and the counts saved
 * for exactly that period.
 */
export async function getPeriodReport(from: string, to: string) {
  await requireAdmin();
  return sql<PeriodRow[]>`
    select p.id, p.sku, p.name, p.category, p.unit, p.price, p.unit_cost,
           coalesce(d.q, 0) as delivered, c.start_qty, c.end_qty,
           (select pc.end_qty from period_counts pc
            where pc.product_id = p.id and pc.date_to < ${from} and pc.end_qty is not null
            order by pc.date_to desc, pc.updated_at desc limit 1) as prev_end
    from products p
    left join (
      select l.product_id, sum(l.qty) as q
      from purchase_lines l join purchases pu on pu.id = l.purchase_id
      where pu.date between ${from} and ${to}
      group by 1
    ) d on d.product_id = p.id
    left join period_counts c on c.product_id = p.id and c.date_from = ${from} and c.date_to = ${to}
    where p.active or d.q is not null or c.id is not null
    order by p.category nulls last, p.name
  `;
}

/* ── admin: bilan dashboard ───────────────────────────────────────── */

export type BilanPeriod = { from: string; to: string; counted: number };

/** Periods that have saved counts, latest first. */
export async function getBilanPeriods() {
  await requireAdmin();
  return sql<BilanPeriod[]>`
    select date_from as from, date_to as to,
           count(*) filter (where start_qty is not null and end_qty is not null)::int as counted
    from period_counts group by 1, 2 order by date_to desc, date_from desc
  `;
}

export type BilanSummary = {
  from: string; to: string; revenue: number; cogs: number; expenses: number; payroll: number;
};

/*
 * A product's movement over a saved period, as the bilan page works it out:
 * start + deliveries − end, priced at the product's current price and cost.
 * Only products with both counts take part.
 */
const bilanLines = sql`
  select pc.date_from, pc.date_to, pc.product_id, p.price, p.unit_cost,
         pc.start_qty + coalesce((
           select sum(l.qty) from purchase_lines l join purchases pu on pu.id = l.purchase_id
           where l.product_id = pc.product_id and pu.date between pc.date_from and pc.date_to
         ), 0) - pc.end_qty as out
  from period_counts pc join products p on p.id = pc.product_id
  where pc.start_qty is not null and pc.end_qty is not null
`;

/** Revenue, cost of goods and charges for the latest saved periods (oldest first), for the trend. */
export async function getBilanHistory(limit = 8) {
  await requireAdmin();
  const rows = await sql<BilanSummary[]>`
    with per as (
      select date_from, date_to from period_counts group by 1, 2 order by date_to desc, date_from desc limit ${limit}
    ),
    l as (${bilanLines})
    select per.date_from as from, per.date_to as to,
           coalesce(sum(l.out * l.price), 0) as revenue,
           coalesce(sum(l.out * l.unit_cost), 0) as cogs,
           (select coalesce(sum(amount), 0) from expenses e where e.date between per.date_from and per.date_to) as expenses,
           (select coalesce(sum(amount), 0) from payroll y where y.date between per.date_from and per.date_to) as payroll
    from per left join l on l.date_from = per.date_from and l.date_to = per.date_to
    group by per.date_from, per.date_to
    order by per.date_to, per.date_from
  `;
  return rows;
}

/** The charges and money movements dated inside a period, for the dashboard. */
export async function getPeriodCharges(from: string, to: string) {
  await requireAdmin();
  const byExpense = await sql<{ label: string; amount: number }[]>`
    select category as label, sum(amount) as amount
    from expenses where date between ${from} and ${to} group by 1 order by 2 desc
  `;
  const [row] = await sql<{ payroll: number; purchased: number; purchased_unpaid: number; losses: number }[]>`
    select
      (select coalesce(sum(amount), 0) from payroll where date between ${from} and ${to}) as payroll,
      (select coalesce(sum(l.qty * l.unit_cost), 0) from purchase_lines l join purchases pu on pu.id = l.purchase_id
         where pu.date between ${from} and ${to}) as purchased,
      (select coalesce(sum(l.qty * l.unit_cost), 0) from purchase_lines l join purchases pu on pu.id = l.purchase_id
         where pu.date between ${from} and ${to} and not pu.paid) as purchased_unpaid,
      (select coalesce(-sum(qty * unit_cost), 0) from stock_adjustments where date between ${from} and ${to} and qty < 0) as losses
  `;
  return { byExpense, ...row };
}

export type BilanLine = {
  date_from: string; date_to: string; product_id: number; name: string; unit: string;
  price: number; unit_cost: number; start_qty: number; end_qty: number; out: number;
};

/** Every counted product line of every saved bilan that overlaps [from, to]. */
export async function getBilanLines(from: string, to: string) {
  await requireAdmin();
  return sql<BilanLine[]>`
    select l.date_from, l.date_to, l.product_id, p.name, p.unit, l.price, l.unit_cost, pc.start_qty, pc.end_qty, l.out
    from (${bilanLines}) l
    join products p on p.id = l.product_id
    join period_counts pc on pc.product_id = l.product_id and pc.date_from = l.date_from and pc.date_to = l.date_to
    where l.date_from <= ${to} and l.date_to >= ${from}
    order by l.date_from, l.date_to, p.name
  `;
}
