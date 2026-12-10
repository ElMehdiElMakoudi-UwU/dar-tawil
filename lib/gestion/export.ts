import "server-only";
import { requireAdmin } from "./auth";
import { sql } from "./db";
import { packagingFigures } from "./packaging";
import type { Sheet } from "./xlsx";

/*
 * Admin-only downloads: the year's books as a workbook for the accountant,
 * and a full JSON backup of the database. Headers are in French, the
 * accountant's language, whatever the screen language.
 */

const d = (v: string | null) => (v ? { date: v } : null);
const m = (v: number | null) => (v == null ? null : { money: v });

export async function yearWorkbook(year: number): Promise<Sheet[]> {
  await requireAdmin();
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;

  const [sales, payments, invoices, purchases, expenses, payroll, movements, counts, tillOut, adjustments, products, customers, packReceipts, packCounts] = await Promise.all([
    sql`
      select s.date, s.order_no, ro.order_no as return_of, c.name as customer, s.channel, p.sku, p.name as product, s.variant,
             s.qty, s.unit, s.unit_price, s.discount_pct, s.qty * s.unit_price * (1 - s.discount_pct / 100) as total,
             s.qty * s.unit_cost as cogs, s.payment, s.paid, i.no as invoice, u.name as by
      from sales s join products p on p.id = s.product_id
      left join customers c on c.id = s.customer_id left join users u on u.id = s.created_by
      left join sales ro on ro.id = s.return_of left join invoices i on i.order_no = s.order_no
      where s.date between ${from} and ${to} order by s.date, s.order_no, s.id`,
    sql`
      select sp.date, sp.order_no, c.name as customer, sp.amount, sp.payment, u.name as by
      from sale_payments sp left join users u on u.id = sp.created_by
      left join lateral (select customer_id from sales where order_no = sp.order_no limit 1) s on true
      left join customers c on c.id = s.customer_id
      where sp.date between ${from} and ${to} order by sp.date, sp.id`,
    sql`
      select i.no, i.date, i.order_no, i.customer_name, i.customer_ice, i.customer_address,
             (select sum(qty * unit_price * (1 - discount_pct / 100)) from sales where order_no = i.order_no) as total
      from invoices i where i.year = ${year} order by i.seq`,
    sql`
      select pu.date, pu.supplier, pu.ref, p.sku, p.name as product, l.qty, p.unit, l.unit_cost, l.qty * l.unit_cost as total, pu.paid, pu.notes
      from purchase_lines l join purchases pu on pu.id = l.purchase_id join products p on p.id = l.product_id
      where pu.date between ${from} and ${to} order by pu.date, pu.id, l.position`,
    sql`select date, category, description, amount, payment, notes from expenses where date between ${from} and ${to} order by date, id`,
    sql`
      select p.date, p.period, e.name as employee, p.kind, p.amount, p.notes
      from payroll p join employees e on e.id = p.employee_id
      where p.date between ${from} and ${to} order by p.date, p.id`,
    sql`select date, account, direction, category, amount, notes from cash_movements where date between ${from} and ${to} order by date, id`,
    sql`select date, opening, counted, float_left, notes from cash_counts where date between ${from} and ${to} order by date`,
    sql`select t.date, t.description, t.amount, u.name as by from till_expenses t left join users u on u.id = t.created_by where t.date between ${from} and ${to} order by t.date, t.id`,
    sql`
      select a.date, p.sku, p.name as product, a.qty, p.unit, a.reason, a.qty * a.unit_cost as value, a.notes, u.name as by
      from stock_adjustments a join products p on p.id = a.product_id left join users u on u.id = a.created_by
      where a.date between ${from} and ${to} order by a.date, a.id`,
    sql`
      select p.sku, p.name, p.category, p.unit, p.unit_cost, p.price, p.active,
             p.opening_stock + coalesce((select sum(qty) from purchase_lines where product_id = p.id), 0)
               - coalesce((select sum(qty * factor) from sales where product_id = p.id), 0)
               + coalesce((select sum(qty) from stock_adjustments where product_id = p.id), 0) as stock
      from products p order by p.category nulls last, p.name`,
    sql`
      select c.name, c.phone, c.city, c.type, c.ice, c.address, c.notes,
             coalesce((select sum(qty * unit_price * (1 - discount_pct / 100)) from sales where customer_id = c.id), 0) as spent,
             coalesce((select sum(o.owed) from (
               select greatest(sum(s.qty * s.unit_price * (1 - s.discount_pct / 100))
                        - coalesce((select sum(amount) from sale_payments where order_no = s.order_no), 0), 0) as owed
               from sales s where s.customer_id = c.id and not s.paid group by s.order_no) o), 0) as owed
      from customers c order by c.name`,
    sql`
      select r.date, i.name as item, r.qty, i.unit, r.unit_cost, r.qty * r.unit_cost as total, r.supplier, r.notes
      from packaging_receipts r join packaging_items i on i.id = r.item_id
      where r.date between ${from} and ${to} order by r.date, r.id`,
    sql`
      select to_char(c.month, 'YYYY-MM') as month, i.name as item, i.unit, c.opening_qty, coalesce(c.opening_cost, i.unit_cost) as opening_cost,
             coalesce(r.q, 0) as received, coalesce(r.v, 0) as received_value, c.closing_qty
      from packaging_counts c join packaging_items i on i.id = c.item_id
      left join lateral (
        select sum(qty) as q, sum(qty * unit_cost) as v from packaging_receipts
        where item_id = c.item_id and date >= c.month and date < c.month + interval '1 month'
      ) r on true
      where c.month between ${from} and ${to} order by c.month, i.name`,
  ]);

  return [
    {
      name: "Ventes",
      columns: ["Date", "N°", "Avoir sur", "Client", "Canal", "SKU", "Produit", "Variante", "Qté", "Unité", "Prix unit.", "Remise %", "Total", "Coût", "Marge", "Paiement", "Payé", "Facture", "Vendeur"],
      rows: sales.map((r) => [
        d(r.date), r.order_no, r.return_of, r.customer, r.channel, r.sku, r.product, r.variant, r.qty, r.unit, m(r.unit_price),
        r.discount_pct || null, m(r.total), m(r.cogs), m(r.total - r.cogs), r.payment, r.paid, r.invoice, r.by,
      ]),
    },
    {
      name: "Encaissements",
      columns: ["Date", "Vente", "Client", "Montant", "Paiement", "Saisi par"],
      rows: payments.map((r) => [d(r.date), r.order_no, r.customer, m(r.amount), r.payment, r.by]),
    },
    {
      name: "Factures",
      columns: ["N°", "Date", "Vente", "Client", "ICE", "Adresse", "Total TTC"],
      rows: invoices.map((r) => [r.no, d(r.date), r.order_no, r.customer_name, r.customer_ice, r.customer_address, m(r.total)]),
    },
    {
      name: "Achats",
      columns: ["Date", "Fournisseur", "Réf.", "SKU", "Produit", "Qté", "Unité", "Coût unit.", "Total", "Payé", "Notes"],
      rows: purchases.map((r) => [d(r.date), r.supplier, r.ref, r.sku, r.product, r.qty, r.unit, m(r.unit_cost), m(r.total), r.paid, r.notes]),
    },
    {
      name: "Dépenses",
      columns: ["Date", "Catégorie", "Description", "Montant", "Paiement", "Notes"],
      rows: expenses.map((r) => [d(r.date), r.category, r.description, m(r.amount), r.payment, r.notes]),
    },
    {
      name: "Paie",
      columns: ["Date", "Mois", "Employé", "Type", "Montant", "Notes"],
      rows: payroll.map((r) => [d(r.date), r.period, r.employee, ({ salary: "Salaire", advance: "Avance", bonus: "Prime" } as Record<string, string>)[r.kind], m(r.amount), r.notes]),
    },
    {
      name: "Trésorerie",
      columns: ["Date", "Compte", "Sens", "Motif", "Montant", "Notes"],
      rows: movements.map((r) => [
        d(r.date), r.account === "cash" ? "Espèces" : "Banque", r.direction === "in" ? "Entrée" : "Sortie", r.category,
        m(r.direction === "in" ? r.amount : -r.amount), r.notes,
      ]),
    },
    {
      name: "Comptages caisse",
      columns: ["Date", "Fond d’ouverture", "Compté", "Fond laissé", "Notes"],
      rows: counts.map((r) => [d(r.date), m(r.opening), m(r.counted), r.float_left == null ? null : m(r.float_left), r.notes]),
    },
    {
      name: "Dépenses de caisse",
      columns: ["Date", "Motif", "Montant", "Saisi par"],
      rows: tillOut.map((r) => [d(r.date), r.description, m(r.amount), r.by]),
    },
    {
      name: "Pertes & inventaire",
      columns: ["Date", "SKU", "Produit", "Qté", "Unité", "Motif", "Valeur au coût", "Notes", "Saisi par"],
      rows: adjustments.map((r) => [
        d(r.date), r.sku, r.product, r.qty, r.unit,
        ({ waste: "Périmé / abîmé", damaged: "Cassé", sample: "Dégustation", own_use: "Usage interne", count: "Inventaire", other: "Autre" } as Record<string, string>)[r.reason],
        m(r.value), r.notes, r.by,
      ]),
    },
    {
      name: "Stock actuel",
      columns: ["SKU", "Produit", "Catégorie", "Unité", "Coût", "Prix", "En vente", "Stock", "Valeur au coût"],
      rows: products.map((r) => [r.sku, r.name, r.category, r.unit, m(r.unit_cost), m(r.price), r.active, r.stock, m(Math.max(r.stock, 0) * r.unit_cost)]),
    },
    {
      name: "Emballage - livraisons",
      columns: ["Date", "Article", "Qté", "Unité", "Coût unit.", "Total", "Fournisseur", "Notes"],
      rows: packReceipts.map((r) => [d(r.date), r.item, r.qty, r.unit, m(r.unit_cost), m(r.total), r.supplier, r.notes]),
    },
    {
      name: "Emballage - inventaire",
      columns: ["Mois", "Article", "Unité", "Stock initial", "Livraisons", "Stock final", "Consommé", "Coût moyen (CMUP)", "Valeur consommée", "Valeur stock final"],
      rows: packCounts.map((r) => {
        const f = packagingFigures(
          { unit_cost: r.opening_cost, opening_cost: r.opening_cost, prev_avg: null, received_qty: r.received, received_value: r.received_value },
          r.opening_qty,
          r.closing_qty,
        );
        return [r.month, r.item, r.unit, r.opening_qty, r.received, r.closing_qty, f.used, m(f.avg), m(f.usedValue), m(f.closingValue)];
      }),
    },
    {
      name: "Clients",
      columns: ["Nom", "Téléphone", "Ville", "Type", "ICE", "Adresse", "Notes", "Total dépensé", "Doit"],
      rows: customers.map((r) => [r.name, r.phone, r.city, r.type, r.ice, r.address, r.notes, m(r.spent), m(r.owed)]),
    },
  ];
}

/** Tables in an order that respects their foreign keys; sessions are left out. */
export const backupTables = [
  "users", "lists", "settings", "products", "product_variants", "customers", "employees",
  "orders", "order_lines", "sales", "sale_payments", "invoices",
  "purchases", "purchase_lines", "expenses", "charges", "charge_months", "packaging_items", "packaging_receipts", "packaging_counts", "payroll", "cash_movements", "cash_counts", "till_expenses", "stock_controls", "stock_adjustments", "stock_control_lines",
  "catalog_packs", "catalog_variants", "catalog_images", "audit_log",
] as const;
export const backupSequences = ["order_seq", "prep_order_seq", "return_seq"] as const;

/** Everything needed to rebuild the database with scripts/restore-backup.mjs. */
export async function fullBackup() {
  await requireAdmin();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const tables: Record<string, readonly unknown[]> = {};
    for (const t of backupTables) {
      // Uploaded photos go out as Postgres hex text ('\x…'), which the
      // restore script's json_populate_recordset casts straight back to bytea.
      tables[t] =
        t === "catalog_images"
          ? await tx`select id, variant_id, position, src, mime, data::text as data, created_at from catalog_images order by 1`
          : await tx`select * from ${tx(t)} order by 1`;
    }
    const sequences: Record<string, number> = {};
    for (const s of backupSequences) {
      const [r] = await tx<{ last_value: number; is_called: boolean }[]>`select last_value::int, is_called from ${tx(s)}`;
      sequences[s] = r.is_called ? r.last_value : 0;
    }
    const [{ name: migration }] = await tx<{ name: string }[]>`select max(name) as name from schema_migrations`;
    return { app: "dar-tawil", format: 1, migration, created_at: new Date().toISOString(), sequences, tables };
  });
}
