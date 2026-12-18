"use server";

import bcrypt from "bcryptjs";
import type { TransactionSql } from "postgres";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createSession, destroySession, endAllSessions, requireAdmin, requireUser } from "@/lib/gestion/auth";
import { sql } from "@/lib/gestion/db";
import { checked, date, handle, id, InputError, number, oneOf, text, type FormState } from "@/lib/gestion/form";
import { fill, isLang, langs, type Dict } from "@/lib/gestion/i18n";
import { mad, today } from "@/lib/gestion/format";
import { getLang, getT, LANG_COOKIE } from "@/lib/gestion/lang";
import { mailConfigured, sendMail } from "@/lib/gestion/mail";
import { tillEmail, weeklyEmail } from "@/lib/gestion/weekly";
import { adjustReasons } from "@/lib/gestion/adjust";
import { audit, changes } from "@/lib/gestion/audit";
import { chargeKinds, chargePeriods } from "@/lib/gestion/charges";
import { openingCost } from "@/lib/gestion/packaging";
import { adminRecipientsUnchecked, businessKeys, getPackagingMonth, openingFloat, orderStatuses } from "@/lib/gestion/queries";
import { insertSale, linesTotal, parseLines } from "@/lib/gestion/sale-lines";
import { parseDeals } from "@/lib/deals";

/*
 * Every action re-checks the role itself: server actions are public HTTP
 * endpoints, whatever the page that renders the form does.
 */

const refresh = () => revalidatePath("/gestion", "layout");
const round2 = (n: number) => Math.round(n * 100) / 100;

/* ── language ───────────────────────────────────────────────────────── */

/** Open to signed-out visitors too: the sign-in page has the switch. */
export async function setLang(fd: FormData) {
  const lang = fd.get("lang");
  if (!isLang(lang)) return;
  await setLangCookie(lang);
  refresh();
}

async function setLangCookie(lang: string) {
  (await cookies()).set(LANG_COOKIE, lang, { path: "/gestion", maxAge: 365 * 86_400, sameSite: "lax" });
}

/* ── sign in / out ────────────────────────────────────────────────── */

// Small in-memory brake on password guessing: 8 failures per email or IP
// per 15 minutes. Resets when the server restarts, which is fine for one box.
const failures = new Map<string, { count: number; until: number }>();
const WINDOW = 15 * 60_000;

function blocked(key: string) {
  const f = failures.get(key);
  return !!f && f.until > Date.now() && f.count >= 8;
}
function fail(key: string) {
  const f = failures.get(key);
  if (!f || f.until < Date.now()) failures.set(key, { count: 1, until: Date.now() + WINDOW });
  else f.count++;
}

export async function login(_: FormState, fd: FormData): Promise<FormState> {
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const password = String(fd.get("password") ?? "");
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
  const keys = [`e:${email}`, `i:${ip}`];

  const t = await getT();
  if (keys.some(blocked)) return { error: t.err.tooMany, at: Date.now() };

  const [user] = await sql<{ id: number; password_hash: string; lang: string }[]>`
    select id, password_hash, lang from users where email = ${email} and active
  `;
  // Compare against a dummy hash when the email is unknown so timing doesn't tell.
  const ok = await bcrypt.compare(password, user?.password_hash ?? "$2b$12$8dLVHjwtwF0WsE/d8ZZibe.KMag76OTIX29JR4K43yrlszAurqMiS");
  if (!user || !ok) {
    keys.forEach(fail);
    return { error: t.err.wrongLogin, at: Date.now() };
  }
  keys.forEach((k) => failures.delete(k));
  await createSession(user.id);
  await setLangCookie(user.lang);
  redirect("/gestion");
}

export async function logout() {
  await destroySession();
  redirect("/gestion/login");
}

/** Creates the very first admin. Refuses once any user exists. */
export async function setup(_: FormState, fd: FormData): Promise<FormState> {
  const result = await handle(async (t) => {
    const name = text(fd, "name", { required: true, label: t.field.name })!;
    const email = loginId(fd);
    const password = passwordField(fd);
    const hash = await bcrypt.hash(password, 12);
    const created = await sql.begin(async (tx) => {
      await tx`lock table users in exclusive mode`;
      const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from users`;
      if (n > 0) return null;
      const [u] = await tx<{ id: number }[]>`
        insert into users (name, email, password_hash, role) values (${name}, ${email}, ${hash}, 'admin') returning id
      `;
      return u.id;
    });
    if (!created) throw new InputError("setupDone");
    await createSession(created);
  });
  if (result?.error) return result;
  redirect("/gestion");
}

/** The sign-in name: an email or a plain username (some staff have no email). Stored in users.email. */
function loginId(fd: FormData) {
  const v = String(fd.get("email") ?? "").trim().toLowerCase();
  if (!/^[a-z0-9._@+-]{3,}$/.test(v)) throw new InputError("loginId");
  return v;
}

function passwordField(fd: FormData, key = "password") {
  const p = String(fd.get(key) ?? "");
  if (p.length < 8) throw new InputError("password8");
  return p;
}

/* ── sales ────────────────────────────────────────────────────────── */

/**
 * The fields shared by "New sale" and "Edit sale". Only admins choose the
 * day (to record a sale that wasn't keyed in on the day); a staff sale is
 * always dated today, whatever date the form sends, so a till left open past
 * midnight still saves on the right day.
 */
function saleFields(fd: FormData, t: Dict, role: string) {
  return {
    day: role === "admin" ? date(fd, "date", t.field.date) : today(),
    customerName: text(fd, "customer"),
    channel: text(fd, "channel"),
    payment: text(fd, "payment"),
    paid: checked(fd, "paid"),
    lines: parseLines(fd),
  };
}

async function customerId(tx: TransactionSql<any>, name: string | null) {
  if (!name) return null;
  const [c] = await tx<{ id: number }[]>`
    insert into customers (name) values (${name})
    on conflict (name) do update set name = excluded.name returning id
  `;
  return c.id;
}

/** Hands the sale number back too, so the till can print its receipt. */
export async function createSale(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  let orderNo: string | undefined;
  const result = await handle(async (t) => {
    const f = saleFields(fd, t, user.role);
    // Put on a customer's account: the debt has to belong to someone.
    if (!f.paid && !f.customerName) throw new InputError("customerForCredit");
    // A walk-in's haggled amount off the whole ticket, folded into every line's discount
    // so totals, profit and exports stay right; the journal keeps the amount itself.
    const subtotal = round2(linesTotal(f.lines));
    const rebate = round2(number(fd, "rebate", { min: 0, label: t.pos.rebate }) ?? 0);
    if (rebate > 0 && rebate >= subtotal) throw new InputError("rebateOverTotal", { amount: mad(subtotal) });
    if (rebate > 0) {
      const keep = 1 - rebate / subtotal;
      for (const l of f.lines) l.discount = Math.round((100 - (100 - l.discount) * keep) * 1e6) / 1e6;
    }
    orderNo = await sql.begin(async (tx) => {
      const no = await insertSale(tx, { ...f, customerId: await customerId(tx, f.customerName), userId: user.id });
      if (f.day !== today()) await audit(tx, user.id, "sale_backdated", no, { date: f.day, total: round2(linesTotal(f.lines)) });
      if (rebate > 0) await audit(tx, user.id, "sale_discounted", no, { subtotal, amount: rebate, total: round2(subtotal - rebate) });
      return no;
    });
    refresh();
    return fill(t.ok.orderSaved, { no: orderNo });
  });
  return result?.ok && orderNo ? { ...result, ref: orderNo } : result;
}

/**
 * Rewrites a sale in place, under the same number. Admins can correct any
 * sale; staff only their own, on the day they made it. A sale that was
 * invoiced, has returns, or came from an order is changed another way.
 */
export async function updateSale(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const no = text(fd, "order_no", { required: true })!;
  const result = await handle(async (t) => {
    const f = saleFields(fd, t, user.role);
    await sql.begin(async (tx) => {
      const lines = await tx<{ id: number; date: string; created_by: number | null; return_of: number | null; product_id: number }[]>`
        select id, date, created_by, return_of, product_id from sales where order_no = ${no} for update
      `;
      if (!lines.length) throw new InputError("missing");
      if (lines.some((l) => l.return_of)) throw new InputError("returnNoEdit");
      if (user.role !== "admin" && !lines.every((l) => l.created_by === user.id && l.date === today())) {
        throw new InputError("editOwnToday");
      }
      await assertChangeable(tx, no);
      const [order] = await tx<{ no: string }[]>`select no from orders where sale_no = ${no}`;
      if (order) throw new InputError("fromOrder", { no: order.no });

      const [{ received }] = await tx<{ received: number }[]>`
        select coalesce(sum(amount), 0) as received from sale_payments where order_no = ${no}
      `;
      if (received > linesTotal(f.lines) + 0.005) throw new InputError("receivedOverTotal", { amount: received.toFixed(2) });

      const [before] = await tx<{ date: string; total: number; payment: string | null; paid: boolean; lines: number }[]>`
        select min(date) as date, round(sum(qty * unit_price * (1 - discount_pct / 100)), 2) as total,
               min(payment) as payment, bool_and(paid) as paid, count(*)::int as lines
        from sales where order_no = ${no}
      `;
      const after = { date: f.day, total: round2(linesTotal(f.lines)), payment: f.payment, paid: f.paid, lines: f.lines.length };
      await audit(tx, user.id, "sale_edited", no, changes(before, after));

      // Same number and author; costs are the products' current ones, as when an order is edited.
      await tx`delete from sales where order_no = ${no}`;
      await insertSale(tx, {
        ...f, no, customerId: await customerId(tx, f.customerName), userId: lines[0].created_by ?? user.id,
        keepArchived: lines.map((l) => l.product_id),
      });
    });
    refresh();
  });
  if (result?.error) return result;
  redirect(`/gestion/sales/${encodeURIComponent(no)}`);
}

/** An invoice can't change once issued: a mistake on it is fixed with a credit note. */
async function assertNotInvoiced(tx: TransactionSql<any>, no: string) {
  const [inv] = await tx<{ no: string }[]>`select no from invoices where order_no = ${no}`;
  if (inv) throw new InputError("invoiced", { no: inv.no });
}

/** Rewriting a sale would also drop the returns made against it. */
async function assertChangeable(tx: TransactionSql<any>, no: string) {
  await assertNotInvoiced(tx, no);
  const [ret] = await tx<{ no: string }[]>`
    select r.order_no as no from sales r join sales s on s.id = r.return_of where s.order_no = ${no} limit 1
  `;
  if (ret) throw new InputError("hasReturns", { no: ret.no });
}

/** Staff can mark an order paid; only admins can flip it back to unpaid. */
export async function setOrderPaid(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  return handle(async (t) => {
    const orderNo = text(fd, "order_no", { required: true })!;
    const paid = fd.get("paid") === "true";
    if (!paid && user.role !== "admin") throw new InputError("unpaidAdmin");
    await sql.begin(async (tx) => {
      if (paid) await settleRest(tx, orderNo, user.id);
      else await audit(tx, user.id, "sale_unpaid", orderNo);
      await tx`update sales set paid = ${paid} where order_no = ${orderNo}`;
      // A sale made from a delivered order: keep the order in step.
      await tx`update orders set paid = ${paid} where sale_no = ${orderNo}`;
    });
    refresh();
  });
}

/**
 * Settling a sale that was partly paid, or paid on a later day: what was
 * left is recorded as a payment today, so the till sees the money the day it
 * came in. A sale paid in full on its own day needs no payment line.
 */
async function settleRest(tx: TransactionSql<any>, orderNo: string, userId: number) {
  await tx`
    insert into sale_payments (order_no, date, amount, payment, created_by)
    select ${orderNo}, ${today()}, x.total - x.received, x.payment, ${userId}
    from (
      select sum(s.qty * s.unit_price * (1 - s.discount_pct / 100)) as total, min(s.payment) as payment, min(s.date) as day,
             bool_and(s.paid) as paid,
             (select coalesce(sum(amount), 0) from sale_payments where order_no = ${orderNo}) as received,
             exists (select 1 from sale_payments where order_no = ${orderNo}) as has_payments
      from sales s where s.order_no = ${orderNo}
    ) x
    where not x.paid and (x.has_payments or x.day < ${today()}) and x.total - x.received > 0.005
  `;
}

export async function deleteSale(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    await sql.begin(async (tx) => {
      const [line] = await tx<{ order_no: string }[]>`select order_no from sales where id = ${id(fd)} for update`;
      if (!line) throw new InputError("missing");
      await assertNotInvoiced(tx, line.order_no);
      // Returns made on this line go with it, unless one was invoiced.
      const [inv] = await tx<{ no: string }[]>`
        select i.no from invoices i join sales r on r.order_no = i.order_no where r.return_of = ${id(fd)} limit 1
      `;
      if (inv) throw new InputError("invoiced", { no: inv.no });
      const [s] = await tx<{ order_no: string; sku: string; qty: number; unit: string; total: number }[]>`
        delete from sales where id = ${id(fd)}
        returning order_no, (select sku from products where id = product_id) as sku, qty, unit,
                  round(qty * unit_price * (1 - discount_pct / 100), 2) as total
      `;
      if (s) await audit(tx, user.id, "sale_line_deleted", s.order_no, { product: s.sku, qty: `${s.qty} ${s.unit}`, total: s.total });
      // Its last line gone: so is the money received on it.
      if (s) await tx`delete from sale_payments where order_no = ${s.order_no} and not exists (select 1 from sales where order_no = ${s.order_no})`;
    });
    refresh();
    return t.ok.deleted;
  });
}

/** A whole sale, its lines and the money received on it; stock comes back. Admin only. */
export async function deleteWholeSale(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  const no = text(fd, "order_no", { required: true })!;
  return handle(async (t) => {
    await sql.begin(async (tx) => {
      const lines = await tx<{ id: number }[]>`select id from sales where order_no = ${no} for update`;
      if (!lines.length) throw new InputError("missing");
      await assertChangeable(tx, no);
      // A delivered order's sale goes by moving the order back, so the two stay in step.
      const [order] = await tx<{ no: string }[]>`select no from orders where sale_no = ${no}`;
      if (order) throw new InputError("fromOrder", { no: order.no });
      const [s] = await tx<{ date: string; total: number; lines: number }[]>`
        select min(date) as date, round(sum(qty * unit_price * (1 - discount_pct / 100)), 2) as total, count(*)::int as lines
        from sales where order_no = ${no}
      `;
      await audit(tx, user.id, "sale_deleted", no, s);
      await tx`delete from sales where order_no = ${no}`;
      await tx`delete from sale_payments where order_no = ${no}`;
    });
    refresh();
    return t.ok.deleted;
  });
}

/* ── returns, payments on account, invoices ───────────────────────── */

/**
 * Gives back part or all of a paid sale as a credit note (R00001): negative
 * lines at the price and cost they were sold at, so revenue, profit and stock
 * all go back. Items not fit to sell again are written off as damaged.
 * qty_<line id> fields carry how much of each line comes back.
 */
export async function createReturn(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  const no = text(fd, "order_no", { required: true })!;
  let returnNo = "";
  const result = await handle(async (t) => {
    const day = date(fd, "date", t.field.date);
    const payment = text(fd, "payment");
    const restock = checked(fd, "restock");
    await sql.begin(async (tx) => {
      const lines = await tx<{
        id: number; product_id: number; qty: number; unit: string; factor: number; unit_cost: number;
        paid: boolean; return_of: number | null; returned: number; net: number;
      }[]>`
        select s.id, s.product_id, s.qty, s.unit, s.factor, s.unit_cost, s.paid, s.return_of,
               s.unit_price * (1 - s.discount_pct / 100) as net,
               coalesce((select -sum(r.qty) from sales r where r.return_of = s.id), 0) as returned
        from sales s where s.order_no = ${no} order by s.id for update
      `;
      if (!lines.length) throw new InputError("missing");
      if (lines.some((l) => l.return_of)) throw new InputError("returnOfReturn");
      if (!lines.every((l) => l.paid)) throw new InputError("returnUnpaid");

      const back = lines
        .map((l) => ({ ...l, back: number(fd, `qty_${l.id}`, { min: 0, label: t.field.quantity }) ?? 0 }))
        .filter((l) => l.back > 0);
      if (!back.length) throw new InputError("returnNothing");
      for (const l of back) {
        if (l.back > l.qty - l.returned + 0.0005) throw new InputError("returnTooMuch", { qty: l.qty - l.returned });
      }

      returnNo = (await tx<{ no: string }[]>`select 'R' || lpad(nextval('return_seq')::text, 5, '0') as no`)[0].no;
      await audit(tx, user.id, "return_created", returnNo, { of: no, total: round2(back.reduce((s, l) => s + l.back * l.net, 0)), restock });
      for (const l of back) {
        const [r] = await tx<{ id: number }[]>`
          insert into sales (date, order_no, customer_id, channel, product_id, variant, qty, unit, factor, unit_price,
                             discount_pct, unit_cost, payment, paid, created_by, return_of)
          select ${day}, ${returnNo}, customer_id, channel, product_id, variant, ${-l.back}, unit, factor, unit_price,
                 discount_pct, unit_cost, coalesce(${payment}, payment), true, ${user.id}, id
          from sales where id = ${l.id}
          returning id
        `;
        if (!restock) {
          await tx`
            insert into stock_adjustments (date, product_id, qty, reason, unit_cost, notes, sale_id, created_by)
            values (${day}, ${l.product_id}, ${-l.back * l.factor}, 'damaged', ${l.unit_cost / l.factor},
                    ${fill(t.adjust.fromReturn, { no: returnNo })}, ${r.id}, ${user.id})
          `;
        }
      }
    });
    refresh();
  });
  if (result?.error) return result;
  redirect(`/gestion/sales/${returnNo}`);
}

/**
 * Money received on what a customer owes: on one sale (order_no), or on a
 * customer's account (customer_id), spread over their oldest sales first.
 * A sale whose balance reaches zero is marked paid.
 */
export async function receivePayment(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  return handle(async (t) => {
    const day = date(fd, "date", t.field.date);
    const amount = number(fd, "amount", { required: true, min: 0.01, label: t.field.amount })!;
    const payment = text(fd, "payment");
    const orderNo = text(fd, "order_no");
    const custId = orderNo ? null : id(fd, "customer_id");

    const settled = await sql.begin(async (tx) => {
      const where = orderNo ? tx`s.order_no = ${orderNo}` : tx`s.customer_id = ${custId}`;
      // Locks the sales so two payments at once can't both take the same balance.
      await tx`select 1 from sales s where ${where} and not s.paid for update`;
      const owed = await tx<{ order_no: string; owed: number }[]>`
        select s.order_no,
               sum(s.qty * s.unit_price * (1 - s.discount_pct / 100))
                 - coalesce((select sum(amount) from sale_payments sp where sp.order_no = s.order_no), 0) as owed
        from sales s where ${where} and not s.paid
        group by s.order_no order by min(s.date), s.order_no
      `;
      const total = owed.reduce((sum, o) => sum + Math.max(o.owed, 0), 0);
      if (total <= 0.005) throw new InputError("nothingOwed");
      if (amount > total + 0.005) throw new InputError("overOwed", { owed: total.toFixed(2) });

      let left = amount;
      const settled: string[] = [];
      for (const o of owed) {
        if (left <= 0.005) break;
        if (o.owed <= 0.005) continue;
        const part = Math.min(left, o.owed);
        await tx`
          insert into sale_payments (order_no, date, amount, payment, created_by)
          values (${o.order_no}, ${day}, ${Math.round(part * 100) / 100}, ${payment}, ${user.id})
        `;
        left -= part;
        if (part >= o.owed - 0.005) settled.push(o.order_no);
      }
      if (settled.length) {
        await tx`update sales set paid = true where order_no in ${tx(settled)}`;
        await tx`update orders set paid = true where sale_no in ${tx(settled)}`;
      }
      return settled.length;
    });
    refresh();
    return settled ? fill(t.ok.paymentSettled, { n: settled }) : t.ok.paymentSaved;
  });
}

/**
 * Issues the invoice for a sale or credit note, numbered F-2026-0001 with no
 * gaps in the year. Once issued it can't be deleted or changed: corrections
 * go through a credit note. The customer's ICE and address are saved on
 * their record too, for next time.
 */
export async function issueInvoice(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  return handle(async (t) => {
    const no = text(fd, "order_no", { required: true })!;
    const day = date(fd, "date", t.field.date);
    const name = text(fd, "customer_name", { required: true, label: t.field.customer })!;
    const ice = text(fd, "customer_ice");
    if (ice && !/^\d{15}$/.test(ice.replace(/\s/g, ""))) throw new InputError("badIce");
    const address = text(fd, "customer_address");

    const invoiceNo = await sql.begin(async (tx) => {
      // One writer at a time, so two invoices never take the same number.
      await tx`lock table invoices in share row exclusive mode`;
      const [sale] = await tx<{ customer_id: number | null }[]>`select min(customer_id) as customer_id from sales where order_no = ${no} having count(*) > 0`;
      if (!sale) throw new InputError("missing");
      const [existing] = await tx<{ no: string }[]>`select no from invoices where order_no = ${no}`;
      if (existing) throw new InputError("invoiced", { no: existing.no });
      const year = Number(day.slice(0, 4));
      const [{ seq, last }] = await tx<{ seq: number; last: string | null }[]>`
        select coalesce(max(seq), 0) + 1 as seq, max(date) as last from invoices where year = ${year}
      `;
      // Numbers follow dates: an invoice can't be dated before the last one.
      if (last && day < last) throw new InputError("invoiceDate", { date: last });
      const invoiceNo = `F-${year}-${String(seq).padStart(4, "0")}`;
      await tx`
        insert into invoices (no, year, seq, order_no, date, customer_name, customer_ice, customer_address, created_by)
        values (${invoiceNo}, ${year}, ${seq}, ${no}, ${day}, ${name}, ${ice?.replace(/\s/g, "") ?? null}, ${address}, ${user.id})
      `;
      if (sale.customer_id) {
        await tx`
          update customers set ice = coalesce(${ice?.replace(/\s/g, "") ?? null}, ice), address = coalesce(${address}, address)
          where id = ${sale.customer_id}
        `;
      }
      return invoiceNo;
    });
    refresh();
    return fill(t.ok.invoiceIssued, { no: invoiceNo });
  });
}

/* ── orders to prepare ────────────────────────────────────────────── */

/**
 * Staff take and edit orders; the customer is added to Customers on the way,
 * like a sale. Editing an order that was already delivered rewrites its sale.
 */
export async function saveOrder(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const result = await handle(async (t) => {
    const orderId = Number(fd.get("id")) || null;
    const customerName = text(fd, "customer", { required: true, label: t.field.customer })!;
    const phone = text(fd, "phone");
    const city = text(fd, "city");
    const dueTime = text(fd, "due_time");
    if (dueTime && !/^\d{2}:\d{2}$/.test(dueTime)) throw new InputError("badTime");
    const lines = parseLines(fd);
    const deposit = number(fd, "deposit", { min: 0, label: t.field.deposit }) ?? 0;
    const total = linesTotal(lines);
    if (deposit > total + 0.005) throw new InputError("depositOverTotal");
    const values = {
      customer_name: customerName,
      phone,
      channel: text(fd, "channel"),
      fulfilment: oneOf(fd, "fulfilment", ["delivery", "pickup"] as const, t.field.fulfilment),
      due_date: date(fd, "due_date", t.field.dueDate),
      due_time: dueTime,
      address: text(fd, "address"),
      city,
      items: text(fd, "items"),
      notes: text(fd, "notes"),
      deposit,
      payment: text(fd, "payment"),
      // A deposit of the whole amount is a full payment.
      paid: checked(fd, "paid") || (total > 0 && deposit >= total - 0.005),
    };

    await sql.begin(async (tx) => {
      // Fills in a known customer's missing phone or city, never overwrites them.
      const [c] = await tx<{ id: number }[]>`
        insert into customers (name, phone, city) values (${customerName}, ${phone}, ${city})
        on conflict (name) do update set phone = coalesce(customers.phone, excluded.phone),
                                         city = coalesce(customers.city, excluded.city)
        returning id
      `;
      const row = { ...values, customer_id: c.id };
      let id = orderId;
      if (id) {
        const updated = await tx`update orders set ${tx(row)} where id = ${id}`;
        if (updated.count !== 1) throw new InputError("missing");
        await tx`delete from order_lines where order_id = ${id}`;
      } else {
        [{ id }] = await tx<{ id: number }[]>`insert into orders ${tx({ ...row, created_by: user.id })} returning id`;
      }
      await tx`
        insert into order_lines ${tx(
          lines.map((l, i) => ({
            order_id: id,
            product_id: l.productId,
            qty: l.qty,
            alt: l.alt === true,
            variant: l.variant ?? null,
            unit_price: l.unitPrice,
            discount_pct: l.discount,
            position: i,
          })),
        )}
      `;
      const [o] = await tx<{ sale_no: string | null }[]>`select sale_no from orders where id = ${id}`;
      if (o.sale_no) {
        await assertChangeable(tx, o.sale_no);
        // Same sale number and date; current product costs.
        const [{ day }] = await tx<{ day: string | null }[]>`select min(date) as day from sales where order_no = ${o.sale_no}`;
        await tx`delete from sales where order_no = ${o.sale_no}`;
        await insertSale(tx, {
          no: o.sale_no, day: day ?? today(), customerId: c.id, channel: values.channel,
          payment: values.payment, paid: values.paid, userId: user.id, lines,
        });
        await syncDeposit(tx, id!, o.sale_no, user.id);
      }
    });
    refresh();
  });
  if (result?.error) return result;
  redirect("/gestion/orders");
}

/**
 * The order's deposit, as a payment received on its sale on the day the
 * order was taken. Replaces the one copied before, if the order was edited.
 */
async function syncDeposit(tx: TransactionSql<any>, orderId: number, saleNo: string, userId: number) {
  await tx`delete from sale_payments where order_no = ${saleNo} and order_id = ${orderId}`;
  await tx`
    insert into sale_payments (order_no, order_id, date, amount, payment, created_by)
    select ${saleNo}, id, (created_at at time zone 'Africa/Casablanca')::date, deposit, payment, ${userId}
    from orders where id = ${orderId} and deposit > 0
  `;
}

/**
 * Moving an order to "delivered" records it as a sale, dated today, with the
 * order's lines and prices; moving it out of "delivered" removes that sale.
 */
export async function setOrderStatus(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  return handle(async (t) => {
    const status = oneOf(fd, "status", orderStatuses, t.field.status);
    const orderId = id(fd);
    await sql.begin(async (tx) => {
      const [o] = await tx<{
        status: string; sale_no: string | null; customer_id: number | null;
        channel: string | null; payment: string | null; paid: boolean;
      }[]>`select status, sale_no, customer_id, channel, payment, paid from orders where id = ${orderId} for update`;
      if (!o) throw new InputError("missing");
      if (o.status === status) return;

      let saleNo = o.sale_no;
      if (status === "delivered" && !saleNo) {
        const lines = await tx<{ productId: number; qty: number; alt: boolean; variant: string | null; unitPrice: number; discount: number }[]>`
          select product_id as "productId", qty, alt, variant, unit_price as "unitPrice", discount_pct as discount
          from order_lines where order_id = ${orderId} order by position, id
        `;
        if (!lines.length) throw new InputError("orderNoLines");
        saleNo = await insertSale(tx, {
          day: today(), customerId: o.customer_id, channel: o.channel,
          payment: o.payment, paid: o.paid, userId: user.id, lines,
        });
        await syncDeposit(tx, orderId, saleNo, user.id);
      } else if (status !== "delivered" && saleNo) {
        await assertChangeable(tx, saleNo);
        await tx`delete from sales where order_no = ${saleNo}`;
        await tx`delete from sale_payments where order_no = ${saleNo}`;
        saleNo = null;
      }
      await tx`update orders set status = ${status}, status_at = now(), sale_no = ${saleNo} where id = ${orderId}`;
    });
    refresh();
  });
}

export async function markOrderPaid(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  return handle(async () => {
    const orderId = id(fd);
    await sql.begin(async (tx) => {
      const [o] = await tx<{ sale_no: string | null }[]>`update orders set paid = true where id = ${orderId} returning sale_no`;
      if (o?.sale_no) {
        await settleRest(tx, o.sale_no, user.id);
        await tx`update sales set paid = true where order_no = ${o.sale_no}`;
      }
    });
    refresh();
  });
}

/** Its sale, if delivered, stays: that money really came in. */
export async function deleteOrder(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const [o] = await sql<{ no: string; customer: string | null; due_date: string }[]>`
      delete from orders where id = ${id(fd)}
      returning no, (select name from customers where id = customer_id) as customer, due_date
    `;
    if (o) await audit(sql, user.id, "order_deleted", o.no, { customer: o.customer, date: o.due_date });
    refresh();
    return t.ok.deleted;
  });
}

/* ── products ─────────────────────────────────────────────────────── */

export async function saveProduct(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  const result = await handle(async (t) => {
    const productId = Number(fd.get("id")) || null;
    const deals = parseDeals(String(fd.get("deals") ?? ""));
    if (!deals) throw new InputError("deals");
    const values = {
      sku: text(fd, "sku", { required: true, label: t.field.sku })!.toUpperCase(),
      name: text(fd, "name", { required: true, label: t.field.name })!,
      category: text(fd, "category"),
      unit: text(fd, "unit") ?? "U",
      unit_cost: number(fd, "unit_cost", { min: 0, label: t.field.unitCost }) ?? 0,
      price: number(fd, "price", { required: true, min: 0, label: t.field.sellingPrice })!,
      opening_stock: number(fd, "opening_stock", { label: t.field.openingStock }) ?? 0,
      reorder_level: number(fd, "reorder_level", { min: 0, label: t.field.reorderLevel }) ?? 0,
      active: productId ? checked(fd, "active") : true,
      ...altUnit(fd, t),
      deals: sql.json(deals),
    };
    const variants = productVariants(fd);
    await sql.begin(async (tx) => {
      let pid = productId;
      if (pid) {
        const [before] = await tx<{ price: number; unit_cost: number; opening_stock: number }[]>`
          select price, unit_cost, opening_stock from products where id = ${pid} for update
        `;
        const { price, unit_cost, opening_stock } = values;
        const diff = before ? changes(before, { price, unit_cost, opening_stock }) : {};
        if (Object.keys(diff).length) await audit(tx, user.id, "product_changed", values.sku, diff);
        await tx`update products set ${tx(values)} where id = ${pid}`;
        await tx`delete from product_variants where product_id = ${pid}`;
      } else {
        [{ id: pid }] = await tx<{ id: number }[]>`insert into products ${tx(values)} returning id`;
      }
      if (variants.length) {
        await tx`insert into product_variants ${tx(variants.map((v, i) => ({ ...v, product_id: pid, position: i })))}`;
      }
    });
    refresh();
  });
  return result;
}

/**
 * Sub-products: rows of variant_label / variant_price / variant_weight, as
 * many as the admin adds. Each is a piece sold from the product's stock at
 * its own price; its weight (in the stock unit, e.g. 0.025 kg) is the stock
 * it uses and, times the cost per kg, what it cost. Blank rows are skipped;
 * a label needs a price; no weight means one stock unit.
 */
function productVariants(fd: FormData) {
  const field = (k: string) => fd.getAll(k).map((v) => String(v).trim().replace(",", "."));
  const labels = fd.getAll("variant_label").map((v) => String(v).trim());
  const prices = field("variant_price");
  const weights = field("variant_weight");
  const out: { label: string; price: number; weight: number }[] = [];
  labels.forEach((label, i) => {
    const rawPrice = prices[i] ?? "";
    const rawWeight = weights[i] ?? "";
    if (!label && !rawPrice && !rawWeight) return;
    const price = Number(rawPrice);
    if (!label || rawPrice === "" || !(price >= 0)) throw new InputError("variantIncomplete");
    const weight = rawWeight === "" ? 1 : Number(rawWeight);
    if (!(weight > 0)) throw new InputError("variantWeight");
    if (out.some((v) => v.label.toLowerCase() === label.toLowerCase())) throw new InputError("variantDuplicate", { label });
    out.push({ label: label.slice(0, 80), price, weight });
  });
  return out;
}

/** The optional second selling unit: all three fields, or none. */
function altUnit(fd: FormData, t: Dict) {
  const alt_unit = text(fd, "alt_unit");
  const alt_factor = number(fd, "alt_factor", { label: t.field.altFactor });
  const alt_price = number(fd, "alt_price", { min: 0, label: t.field.altPrice });
  if (!alt_unit && alt_factor == null && alt_price == null) return { alt_unit: null, alt_factor: null, alt_price: null };
  if (!alt_unit || alt_factor == null || alt_price == null) {
    throw new InputError("altIncomplete");
  }
  if (!(alt_factor > 0)) throw new InputError("altFactor");
  return { alt_unit, alt_factor, alt_price };
}

/* ── stock adjustments ────────────────────────────────────────────── */

/**
 * Stock that leaves without a sale (waste, breakage, samples, own use),
 * or a correction after counting the shelf: for "count", qty is what was
 * counted and the difference is recorded. Staff can record them; only
 * admins see their value or remove them.
 */
export async function createAdjustment(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const reason = oneOf(fd, "reason", adjustReasons, t.field.reason);
    const productId = id(fd, "product_id");
    const day = date(fd, "date", t.field.date);
    const notes = text(fd, "notes");
    const entered = number(fd, "qty", { required: true, min: reason === "other" ? undefined : 0, label: t.field.quantity })!;

    const moved = await sql.begin(async (tx) => {
      const [p] = await tx<{ stock: number; unit_cost: number; unit: string; sku: string }[]>`
        select p.unit_cost, p.unit, p.sku,
               p.opening_stock
                 + coalesce((select sum(qty) from purchase_lines where product_id = p.id), 0)
                 - coalesce((select sum(qty * factor) from sales where product_id = p.id), 0)
                 + coalesce((select sum(qty) from stock_adjustments where product_id = p.id), 0) as stock
        from products p where p.id = ${productId} for update
      `;
      if (!p) throw new InputError("productGone");
      const qty = reason === "count" ? Math.round((entered - p.stock) * 1000) / 1000 : reason === "other" ? entered : -entered;
      if (qty === 0) return null;
      await tx`
        insert into stock_adjustments (date, product_id, qty, reason, unit_cost, notes, created_by)
        values (${day}, ${productId}, ${qty}, ${reason}, ${p.unit_cost}, ${notes}, ${user.id})
      `;
      await audit(tx, user.id, "stock_adjusted", p.sku, { reason, qty: `${qty} ${p.unit}`, date: day });
      return { qty, unit: p.unit };
    });
    if (!moved) {
      if (reason === "count") return t.ok.countMatches;
      throw new InputError("qtyNotZero");
    }
    refresh();
    return fill(t.ok.adjusted, { qty: `${moved.qty > 0 ? "+" : ""}${moved.qty}`, unit: moved.unit });
  });
}

/**
 * A write-off from a return goes with the return, not on its own; one made
 * by a stock control goes with the control.
 */
export async function deleteAdjustment(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const adjustmentId = id(fd);
    const [a] = await sql<{ sale_id: number | null; control_id: number | null }[]>`
      select sale_id, control_id from stock_adjustments where id = ${adjustmentId}
    `;
    if (!a) throw new InputError("missing");
    if (a.sale_id) throw new InputError("adjustFromReturn");
    if (a.control_id) throw new InputError("adjustFromControl");
    const del = await sql<{ sku: string; reason: string; qty: number; date: string }[]>`
      delete from stock_adjustments where id = ${adjustmentId} and sale_id is null and control_id is null
      returning (select sku from products where id = product_id) as sku, reason, qty, date
    `;
    if (del.count !== 1) throw new InputError("missing");
    await audit(sql, user.id, "adjustment_deleted", del[0].sku, { reason: del[0].reason, qty: del[0].qty, date: del[0].date });
    refresh();
    return t.ok.deleted;
  });
}

/* ── customers ────────────────────────────────────────────────────── */

export async function saveCustomer(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  return handle(async (t) => {
    const customerId = Number(fd.get("id")) || null;
    if (customerId && user.role !== "admin") throw new InputError("editCustomerAdmin");
    const values = {
      name: text(fd, "name", { required: true, label: t.field.name })!,
      phone: text(fd, "phone"),
      city: text(fd, "city"),
      type: text(fd, "type"),
      notes: text(fd, "notes"),
      ice: text(fd, "ice"),
      address: text(fd, "address"),
    };
    if (customerId) await sql`update customers set ${sql(values)} where id = ${customerId}`;
    else await sql`insert into customers ${sql(values)}`;
    refresh();
  });
}

/**
 * A customer's negotiated discounts: one "d_<productId>" field per product, in %.
 * Empty or 0 removes it. Changes go to the audit log, as % before → after per SKU.
 */
export async function saveCustomerDiscounts(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const customerId = id(fd, "customer_id");
    const wanted = new Map<number, number>();
    for (const key of fd.keys()) {
      if (!key.startsWith("d_")) continue;
      const pct = number(fd, key, { min: 0, label: t.common.discountPct }) ?? 0;
      if (pct > 100) throw new InputError("discountRange");
      wanted.set(Number(key.slice(2)), Math.round(pct * 100) / 100);
    }
    await sql.begin(async (tx) => {
      const before = await tx<{ product_id: number; sku: string; pct: number }[]>`
        select d.product_id, p.sku, d.pct from customer_discounts d join products p on p.id = d.product_id where d.customer_id = ${customerId}
      `;
      const old = new Map(before.map((b) => [b.product_id, b.pct]));
      const skus = new Map(
        (await tx<{ id: number; sku: string }[]>`select id, sku from products where id = any(${[...wanted.keys()]})`).map((p) => [p.id, p.sku]),
      );
      const diff: Record<string, [unknown, unknown]> = {};
      for (const [productId, pct] of wanted) {
        const was = old.get(productId) ?? 0;
        if (was === pct || !skus.has(productId)) continue;
        diff[skus.get(productId)!] = [was, pct];
        if (pct > 0) {
          await tx`
            insert into customer_discounts (customer_id, product_id, pct) values (${customerId}, ${productId}, ${pct})
            on conflict (customer_id, product_id) do update set pct = excluded.pct
          `;
        } else await tx`delete from customer_discounts where customer_id = ${customerId} and product_id = ${productId}`;
      }
      if (Object.keys(diff).length) {
        const [c] = await tx<{ name: string }[]>`select name from customers where id = ${customerId}`;
        await audit(tx, user.id, "customer_discounts_changed", c?.name ?? customerId, diff);
      }
    });
    refresh();
  });
}

/**
 * The till's "new customer" pop-up: a name and maybe a phone, nothing else.
 * Open to staff, like a sale naming a new customer. Hands the name back so the
 * till can select it; a name that already exists is simply picked.
 */
export async function quickCustomer(_: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  let name: string | undefined;
  const result = await handle(async (t) => {
    name = text(fd, "name", { required: true, label: t.field.name })!;
    const phone = text(fd, "phone");
    await sql`
      insert into customers (name, phone) values (${name}, ${phone})
      on conflict (name) do update set phone = coalesce(customers.phone, excluded.phone)
    `;
    refresh();
  });
  return result?.ok && name ? { ...result, ref: name } : result;
}

export async function deleteCustomer(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    // Their sales stay; they just lose the customer name.
    const [c] = await sql<{ name: string }[]>`delete from customers where id = ${id(fd)} returning name`;
    if (c) await audit(sql, user.id, "customer_deleted", c.name);
    refresh();
    return t.ok.deleted;
  });
}

/* ── purchases ────────────────────────────────────────────────────── */

type PurchaseLine = { productId: number; qty: number; unitCost: number };

/** The `lines` JSON field sent by the purchase form, checked. At least one line. */
function parsePurchaseLines(fd: FormData): PurchaseLine[] {
  let lines: PurchaseLine[];
  try {
    lines = JSON.parse(String(fd.get("lines") ?? "[]"));
  } catch {
    throw new InputError("readProducts");
  }
  if (!Array.isArray(lines)) throw new InputError("readProducts");
  lines = lines.filter((l) => l && l.productId);
  if (!lines.length) throw new InputError("addProduct");
  for (const l of lines) {
    if (!Number.isInteger(l.productId)) throw new InputError("pickProduct");
    if (!(l.qty > 0)) throw new InputError("qtyPositive");
    if (!(l.unitCost >= 0)) throw new InputError("costNegative");
  }
  return lines;
}

/** One supplier delivery, new or edited. Its lines are replaced as a whole. */
export async function savePurchase(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  const purchaseId = Number(fd.get("id")) || null;
  const result = await handle(async (t) => {
    const values = {
      date: date(fd, "date", t.field.date),
      supplier: text(fd, "supplier"),
      ref: text(fd, "ref"),
      paid: checked(fd, "paid"),
      notes: text(fd, "notes"),
    };
    const lines = parsePurchaseLines(fd);
    await sql.begin(async (tx) => {
      let id = purchaseId;
      if (id) {
        const updated = await tx`update purchases set ${tx(values)} where id = ${id}`;
        if (updated.count !== 1) throw new InputError("missing");
        await tx`delete from purchase_lines where purchase_id = ${id}`;
      } else {
        [{ id }] = await tx<{ id: number }[]>`insert into purchases ${tx({ ...values, created_by: user.id })} returning id`;
      }
      await tx`
        insert into purchase_lines ${tx(
          lines.map((l, i) => ({ purchase_id: id, product_id: l.productId, qty: l.qty, unit_cost: l.unitCost, position: i })),
        )}
      `;
      if (checked(fd, "update_cost")) {
        // The same product twice: its last line wins.
        for (const l of lines) await tx`update products set unit_cost = ${l.unitCost} where id = ${l.productId}`;
      }
    });
    refresh();
  });
  if (result?.error || !purchaseId) return result;
  redirect("/gestion/admin/purchases");
}

export async function setPurchasePaid(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const paid = fd.get("paid") === "true";
    const [p] = await sql<{ supplier: string | null; date: string }[]>`update purchases set paid = ${paid} where id = ${id(fd)} returning supplier, date`;
    if (p) await audit(sql, user.id, "purchase_paid", id(fd), { supplier: p.supplier, date: p.date, paid });
    refresh();
  });
}

export async function deletePurchase(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const [p] = await sql<{ supplier: string | null; date: string; total: number }[]>`
      delete from purchases where id = ${id(fd)}
      returning supplier, date, (select round(coalesce(sum(qty * unit_cost), 0), 2) from purchase_lines where purchase_id = purchases.id) as total
    `;
    if (p) await audit(sql, user.id, "purchase_deleted", id(fd), p);
    refresh();
    return t.ok.deleted;
  });
}

/* ── period report ────────────────────────────────────────────────── */

/**
 * The start and end counts of a period report, one `counts` JSON field:
 * [{ productId, start, end }] with null for a count not taken yet. A product
 * with neither count loses its saved row.
 */
export async function savePeriodCounts(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const from = date(fd, "from", t.field.dateFrom);
    const to = date(fd, "to", t.field.dateTo);
    if (to < from) throw new InputError("periodOrder");
    let raw: unknown;
    try {
      raw = JSON.parse(String(fd.get("counts") ?? "[]"));
    } catch {
      throw new InputError("readProducts");
    }
    if (!Array.isArray(raw)) throw new InputError("readProducts");
    const count = (v: unknown) => {
      if (v == null || v === "") return null;
      const n = Number(v);
      if (!Number.isFinite(n)) throw new InputError("notNumber", { label: t.field.quantity });
      if (n < 0) throw new InputError("min", { label: t.field.quantity, min: 0 });
      return n;
    };
    const rows = raw.map((r: { productId?: unknown; start?: unknown; end?: unknown }) => {
      const productId = Number(r?.productId);
      if (!Number.isInteger(productId) || productId <= 0) throw new InputError("readProducts");
      return { productId, start: count(r.start), end: count(r.end) };
    });
    await sql.begin(async (tx) => {
      for (const r of rows) {
        if (r.start == null && r.end == null) {
          await tx`delete from period_counts where date_from = ${from} and date_to = ${to} and product_id = ${r.productId}`;
          continue;
        }
        await tx`
          insert into period_counts (date_from, date_to, product_id, start_qty, end_qty, updated_by)
          values (${from}, ${to}, ${r.productId}, ${r.start}, ${r.end}, ${user.id})
          on conflict (date_from, date_to, product_id) do update
            set start_qty = excluded.start_qty, end_qty = excluded.end_qty,
                updated_by = excluded.updated_by, updated_at = now()
        `;
      }
    });
    refresh();
    return t.ok.countsSaved;
  });
}

export async function deletePeriodCounts(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const from = date(fd, "from", t.field.dateFrom);
    const to = date(fd, "to", t.field.dateTo);
    const del = await sql`delete from period_counts where date_from = ${from} and date_to = ${to}`;
    if (!del.count) throw new InputError("missing");
    await audit(sql, user.id, "bilan_deleted", `${from} → ${to}`, { products: del.count });
    refresh();
    return t.ok.deleted;
  });
}

/* ── expenses ─────────────────────────────────────────────────────── */

export async function createExpense(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const values = {
      date: date(fd, "date", t.field.date),
      category: text(fd, "category", { required: true, label: t.field.category })!,
      description: text(fd, "description"),
      amount: number(fd, "amount", { required: true, min: 0, label: t.field.amount })!,
      payment: text(fd, "payment"),
      notes: text(fd, "notes"),
      created_by: user.id,
    };
    await sql`insert into expenses ${sql(values)}`;
    refresh();
  });
}

export async function deleteExpense(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const [e] = await sql<{ date: string; category: string; amount: number }[]>`delete from expenses where id = ${id(fd)} returning date, category, amount`;
    if (e) await audit(sql, user.id, "expense_deleted", e.category, e);
    refresh();
    return t.ok.deleted;
  });
}

/* ── charges (fixed & variable, for the break-even) ───────────────── */

/** A YYYY-MM month field that may be left empty. */
function optionalMonth(fd: FormData, key: string, label: string) {
  const v = String(fd.get(key) ?? "").trim();
  if (!v) return null;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) throw new InputError("badDate", { label });
  return v;
}

export async function saveCharge(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    const chargeId = Number(fd.get("id")) || null;
    const kind = oneOf(fd, "kind", chargeKinds, t.field.chargeKind);
    const fixed = kind === "fixed";
    const rate = kind === "variable" ? number(fd, "rate", { required: true, min: 0, label: t.field.rate })! : null;
    if (rate != null && rate >= 100) throw new InputError("chargeRate");
    const values = {
      name: text(fd, "name", { required: true, label: t.field.name })!,
      kind,
      amount: fixed ? number(fd, "amount", { required: true, min: 0, label: t.field.amount })! : null,
      period: fixed ? oneOf(fd, "period", chargePeriods, t.field.chargePeriod) : "month",
      rate,
      expense_category: kind === "monthly" ? text(fd, "expense_category") : null,
      start_month: optionalMonth(fd, "start_month", t.field.startMonth),
      end_month: optionalMonth(fd, "end_month", t.field.endMonth),
      notes: text(fd, "notes"),
      active: chargeId ? checked(fd, "active") : true,
    };
    if (values.start_month && values.end_month && values.end_month < values.start_month) throw new InputError("periodOrder");
    if (chargeId) {
      const rows = await sql`update charges set ${sql(values)} where id = ${chargeId} returning id`;
      if (!rows.length) throw new InputError("missing");
    } else {
      await sql`insert into charges ${sql(values)}`;
    }
    refresh();
    return chargeId ? t.ok.saved : t.ok.added;
  });
}

/** One month's amount of a monthly charge; an empty amount clears the month. */
export async function saveChargeMonth(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    const chargeId = id(fd, "charge_id");
    const month = String(fd.get("month") ?? "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new InputError("period");
    const amount = number(fd, "amount", { min: 0, label: t.field.amount });
    const [c] = await sql<{ ok: boolean }[]>`select kind = 'monthly' and expense_category is null as ok from charges where id = ${chargeId}`;
    if (!c?.ok) throw new InputError("missing");
    if (amount == null) await sql`delete from charge_months where charge_id = ${chargeId} and month = ${month}`;
    else
      await sql`
        insert into charge_months (charge_id, month, amount) values (${chargeId}, ${month}, ${amount})
        on conflict (charge_id, month) do update set amount = excluded.amount
      `;
    refresh();
  });
}

export async function deleteCharge(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    await sql`delete from charges where id = ${id(fd)}`;
    refresh();
    return t.ok.deleted;
  });
}

/* ── packaging (bags, boxes, ribbons: a monthly inventory) ─────────── */

export async function savePackagingItem(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    const itemId = Number(fd.get("id")) || null;
    const values = {
      name: text(fd, "name", { required: true, label: t.field.name })!,
      unit: text(fd, "unit") ?? t.packaging.defaultUnit,
      unit_cost: number(fd, "unit_cost", { required: true, min: 0, label: t.field.unitCost })!,
      notes: text(fd, "notes"),
      active: itemId ? checked(fd, "active") : true,
    };
    if (itemId) {
      const rows = await sql`update packaging_items set ${sql(values)} where id = ${itemId} returning id`;
      if (!rows.length) throw new InputError("missing");
    } else {
      await sql`insert into packaging_items ${sql(values)}`;
    }
    refresh();
    return itemId ? t.ok.saved : t.ok.added;
  });
}

export async function deletePackagingItem(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    const itemId = id(fd);
    // Its deliveries and counts are part of past months' charges: keep them.
    const [used] = await sql<{ n: number }[]>`
      select (select count(*) from packaging_receipts where item_id = ${itemId})
           + (select count(*) from packaging_counts where item_id = ${itemId}) as n
    `;
    if (Number(used.n) > 0) throw new InputError("packagingUsed");
    await sql`delete from packaging_items where id = ${itemId}`;
    refresh();
    return t.ok.deleted;
  });
}

/** One packaging delivery: a `qty_<item id>` and `cost_<item id>` per item; items left empty are skipped. */
export async function addPackagingReceipt(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const lines = [...fd.keys()]
      .filter((k) => k.startsWith("qty_") && String(fd.get(k)).trim())
      .map((k) => {
        const itemId = Number(k.slice(4));
        const qty = number(fd, k, { required: true, min: 0, label: t.field.quantity })!;
        if (!Number.isInteger(itemId) || qty <= 0) throw new InputError("qtyPositive");
        const unitCost = number(fd, `cost_${itemId}`, { required: true, min: 0, label: t.field.unitCost })!;
        return { itemId, qty, unitCost };
      });
    if (!lines.length) throw new InputError("required", { label: t.field.quantity });
    const head = { date: date(fd, "date", t.field.date), supplier: text(fd, "supplier"), notes: text(fd, "notes"), created_by: user.id };
    await sql.begin(async (tx) => {
      for (const l of lines) {
        // The item's cost follows its last delivery: the next one starts from it.
        const rows = await tx`update packaging_items set unit_cost = ${l.unitCost} where id = ${l.itemId} returning id`;
        if (!rows.length) throw new InputError("missing");
        await tx`insert into packaging_receipts ${tx({ ...head, item_id: l.itemId, qty: l.qty, unit_cost: l.unitCost })}`;
      }
    });
    refresh();
    return t.ok.added;
  });
}

export async function deletePackagingReceipt(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    await sql`delete from packaging_receipts where id = ${id(fd)}`;
    refresh();
    return t.ok.deleted;
  });
}

/**
 * The month's opening and closing counts, sent together as a `counts` JSON
 * field. The opening stock takes the previous month's average cost (or the
 * item's cost) as it stands when saved.
 */
export async function savePackagingCounts(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const month = String(fd.get("month") ?? "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new InputError("badDate", { label: t.field.month });
    let raw: unknown;
    try {
      raw = JSON.parse(String(fd.get("counts") ?? "[]"));
    } catch {
      throw new InputError("readProducts");
    }
    if (!Array.isArray(raw)) throw new InputError("readProducts");
    const count = (v: unknown) => {
      if (v == null || v === "") return null;
      const n = Number(v);
      if (!Number.isFinite(n)) throw new InputError("notNumber", { label: t.field.quantity });
      if (n < 0) throw new InputError("min", { label: t.field.quantity, min: 0 });
      return n;
    };
    const rows = raw.map((r: { itemId?: unknown; opening?: unknown; closing?: unknown }) => {
      const itemId = Number(r?.itemId);
      if (!Number.isInteger(itemId) || itemId <= 0) throw new InputError("readProducts");
      return { itemId, opening: count(r.opening), closing: count(r.closing) };
    });
    const current = new Map((await getPackagingMonth(month)).map((r) => [r.id, r]));
    const first = `${month}-01`;
    await sql.begin(async (tx) => {
      for (const r of rows) {
        if (r.opening == null && r.closing == null) {
          await tx`delete from packaging_counts where month = ${first} and item_id = ${r.itemId}`;
          continue;
        }
        const row = current.get(r.itemId);
        if (!row) throw new InputError("readProducts");
        const cost = openingCost({ ...row, opening_cost: null });
        await tx`
          insert into packaging_counts (month, item_id, opening_qty, opening_cost, closing_qty, updated_by)
          values (${first}, ${r.itemId}, ${r.opening}, ${cost}, ${r.closing}, ${user.id})
          on conflict (month, item_id) do update
            set opening_qty = excluded.opening_qty, opening_cost = excluded.opening_cost,
                closing_qty = excluded.closing_qty, updated_by = excluded.updated_by, updated_at = now()
        `;
      }
    });
    refresh();
    return t.ok.countsSaved;
  });
}

/* ── staff & payroll ──────────────────────────────────────────────── */

export async function saveEmployee(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireAdmin();
  return handle(async (t) => {
    const employeeId = Number(fd.get("id")) || null;
    const startDate = String(fd.get("start_date") ?? "");
    const values = {
      name: text(fd, "name", { required: true, label: t.field.name })!,
      position: text(fd, "position"),
      phone: text(fd, "phone"),
      monthly_salary: number(fd, "monthly_salary", { min: 0, label: t.field.monthlySalary }) ?? 0,
      start_date: startDate ? date(fd, "start_date", t.field.startDate) : null,
      notes: text(fd, "notes"),
      active: employeeId ? checked(fd, "active") : true,
    };
    // The login: a new account made here, an existing one picked in the list, or none.
    const login = checked(fd, "new_login") ? await loginFields(fd, t) : null;
    const linked = login ? null : Number(fd.get("user_id")) || null;
    if (!values.active && linked === me.id) throw new InputError("ownAdmin");
    let signOut: number | null = null;
    await sql.begin(async (tx) => {
      const userId = login
        ? (await tx<{ id: number }[]>`insert into users ${tx({ ...login, name: values.name })} returning id`)[0].id
        : linked;
      const row = { ...values, user_id: userId };
      if (employeeId) await tx`update employees set ${tx(row)} where id = ${employeeId}`;
      else await tx`insert into employees ${tx(row)}`;
      // Leaving the shop also closes the app: the account is switched off.
      if (!values.active && userId) {
        const [off] = await tx<{ name: string }[]>`update users set active = false where id = ${userId} and active returning name`;
        if (off) {
          await audit(tx, me.id, "user_changed", off.name, changes({ active: true }, { active: false }));
          signOut = userId;
        }
      }
    });
    if (signOut) await endAllSessions(signOut);
    refresh();
    if (login) return fill(t.ok.userCreated, { name: values.name });
  });
}

export async function createPayment(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const period = String(fd.get("period") ?? "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new InputError("period");
    const values = {
      employee_id: id(fd, "employee_id"),
      date: date(fd, "date", t.field.date),
      period,
      kind: oneOf(fd, "kind", ["salary", "advance", "bonus"] as const, t.field.paymentType),
      amount: number(fd, "amount", { required: true, min: 0, label: t.field.amount })!,
      notes: text(fd, "notes"),
      created_by: user.id,
    };
    await sql`insert into payroll ${sql(values)}`;
    refresh();
  });
}

export async function deletePayment(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const [p] = await sql<{ employee: string; period: string; kind: string; amount: number }[]>`
      delete from payroll where id = ${id(fd)}
      returning (select name from employees where id = employee_id) as employee, period, kind, amount
    `;
    if (p) await audit(sql, user.id, "payroll_deleted", p.employee, { period: p.period, kind: p.kind, amount: p.amount });
    refresh();
    return t.ok.deleted;
  });
}

/* ── cash & bank ──────────────────────────────────────────────────── */

export async function createMovement(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const values = {
      date: date(fd, "date", t.field.date),
      account: oneOf(fd, "account", ["cash", "bank"] as const, t.field.account),
      direction: oneOf(fd, "direction", ["in", "out"] as const, t.field.direction),
      category: text(fd, "category", { required: true, label: t.field.category })!,
      amount: number(fd, "amount", { required: true, min: 0.01, label: t.field.amount })!,
      notes: text(fd, "notes"),
      created_by: user.id,
    };
    await sql`insert into cash_movements ${sql(values)}`;
    refresh();
  });
}

export async function deleteMovement(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const [m] = await sql<{ date: string; account: string; direction: string; category: string; amount: number }[]>`
      delete from cash_movements where id = ${id(fd)} returning date, account, direction, category, amount
    `;
    if (m) await audit(sql, user.id, "movement_deleted", m.category, m);
    refresh();
    return t.ok.deleted;
  });
}

export async function saveCount(_: FormState, fd: FormData): Promise<FormState> {
  // Closed from the till by whoever is on it; only an admin may count another day.
  // The cashier counts everything in the drawer, float included, and says how
  // much stays in it for the next day; the rest goes to the manager.
  const user = await requireUser();
  return handle(async (t) => {
    const day = user.role === "admin" ? date(fd, "date", t.field.date) : today();
    const counted = round2(number(fd, "counted", { required: true, min: 0, label: t.field.counted })!);
    const floatLeft = round2(number(fd, "float_left", { required: true, min: 0, label: t.field.floatLeft })!);
    if (floatLeft > counted) throw new InputError("floatAboveCounted");
    const notes = text(fd, "notes");
    await sql.begin(async (tx) => {
      const [before] = await tx<{ counted: number; float_left: number | null }[]>`select counted, float_left from cash_counts where date = ${day} for update`;
      if (before && (before.counted !== counted || before.float_left !== floatLeft)) {
        await audit(tx, user.id, "count_changed", day, changes({ counted: before.counted, float_left: before.float_left }, { counted, float_left: floatLeft }));
      }
      // A recount keeps the day's opening float: an admin may have corrected it.
      await tx`
        insert into cash_counts (date, counted, float_left, opening, notes, created_by)
        values (${day}, ${counted}, ${floatLeft}, ${openingFloat(day)}, ${notes}, ${user.id})
        on conflict (date) do update set counted = excluded.counted, float_left = excluded.float_left, notes = excluded.notes
      `;
    });
    refresh();
    const hand = fill(t.ok.handOver, { amount: mad(counted - floatLeft) });
    if (!mailConfigured()) return `${t.ok.tillClosedOnly} ${hand}`;
    // The count is saved whatever happens to the mail: a failed send is only reported.
    try {
      for (const a of await adminRecipientsUnchecked()) {
        const mail = await tillEmail(isLang(a.lang) ? a.lang : "fr", day, user.name);
        await sendMail(a.email, mail.subject, mail.html, mail.text);
      }
    } catch (e) {
      return `${fill(t.ok.tillMailFailed, { reason: e instanceof Error ? e.message : String(e) })} ${hand}`;
    }
    return `${t.ok.tillClosed} ${hand}`;
  });
}

/** Admin: the float a counted day opened with, when the manager added or took cash before opening. */
export async function saveOpening(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    const day = date(fd, "date", t.field.date);
    const opening = round2(number(fd, "opening", { required: true, min: 0, label: t.field.opening })!);
    await sql.begin(async (tx) => {
      const [before] = await tx<{ opening: number }[]>`select opening from cash_counts where date = ${day} for update`;
      if (!before) throw new InputError("notCountedYet");
      if (before.opening === opening) return;
      await tx`update cash_counts set opening = ${opening} where date = ${day}`;
      await audit(tx, user.id, "count_changed", day, { opening: [before.opening, opening] });
    });
    refresh();
  });
}

/** Admin: the float the first close starts from, when no earlier close left one. Empty clears it. */
export async function saveStandardFloat(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    const amount = number(fd, "standard_float", { min: 0, label: t.field.amount });
    if (amount != null) {
      await sql`insert into settings (key, value) values ('standard_float', ${String(round2(amount))}) on conflict (key) do update set value = excluded.value`;
    } else {
      await sql`delete from settings where key = 'standard_float'`;
    }
    refresh();
  });
}

/** Cash paid out of the till by the cashier; always dated today. */
export async function addTillExpense(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  return handle(async (t) => {
    const amount = round2(number(fd, "amount", { required: true, min: 0.01, label: t.field.amount })!);
    const description = text(fd, "description", { required: true, label: t.field.whatFor })!;
    await sql`insert into till_expenses (date, amount, description, created_by) values (${today()}, ${amount}, ${description}, ${user.id})`;
    refresh();
    return t.ok.added;
  });
}

/** Staff may take back a till expense on the day it was paid; an admin, any day. Always logged. */
export async function deleteTillExpense(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  return handle(async (t) => {
    const onlyToday = user.role === "admin" ? sql`` : sql`and date = ${today()}`;
    const [e] = await sql<{ date: string; description: string; amount: number }[]>`
      delete from till_expenses where id = ${id(fd)} ${onlyToday} returning date, description, amount
    `;
    if (!e) throw new InputError("tillExpenseLocked");
    await audit(sql, user.id, "till_expense_deleted", e.description, e);
    refresh();
    return t.ok.deleted;
  });
}

/* ── monthly target & weekly email ────────────────────────────────── */

/** The monthly revenue target shown on Today and in the weekly email; empty clears it. */
export async function saveTarget(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    const target = number(fd, "monthly_target", { min: 0, label: t.field.amount });
    if (target) {
      await sql`insert into settings (key, value) values ('monthly_target', ${String(target)}) on conflict (key) do update set value = excluded.value`;
    } else {
      await sql`delete from settings where key = 'monthly_target'`;
    }
    refresh();
  });
}

/** Sends this week's summary to the admin asking, to check the mail settings and see what it looks like. */
export async function sendWeeklyNow(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireAdmin();
  return handle(async (t) => {
    if (!mailConfigured()) throw new InputError("mailOff");
    if (!user.email.includes("@")) throw new InputError("noEmail");
    const mail = await weeklyEmail(await getLang());
    try {
      await sendMail(user.email, mail.subject, mail.html, mail.text);
    } catch (e) {
      throw new InputError("mailFailed", { reason: e instanceof Error ? e.message : String(e) });
    }
    return fill(t.ok.weeklySent, { email: user.email });
  });
}

/* ── settings: lists & users ──────────────────────────────────────── */

export async function addListItem(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    const kind = oneOf(fd, "kind", ["channel", "payment", "expense_category", "product_category", "customer_type"] as const, t.field.list);
    const value = text(fd, "value", { required: true, label: t.field.option })!;
    await sql`
      insert into lists (kind, value, position)
      values (${kind}, ${value}, (select coalesce(max(position), 0) + 1 from lists where kind = ${kind}))
    `;
    refresh();
    return t.ok.added;
  });
}

export async function deleteListItem(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    await sql`delete from lists where id = ${id(fd)}`;
    refresh();
    return t.ok.removed;
  });
}

/** The house's legal details for receipts and invoices. */
export async function saveBusiness(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    const vat = number(fd, "vat_rate", { min: 0, label: t.field.vatRate }) ?? 0;
    if (vat >= 100) throw new InputError("min", { label: t.field.vatRate, min: 0 });
    const rows = businessKeys.map((key) => ({
      key,
      value: key === "vat_rate" ? String(vat) : String(fd.get(key) ?? "").trim(),
    }));
    await sql`
      insert into settings ${sql(rows)}
      on conflict (key) do update set value = excluded.value
    `;
    refresh();
  });
}

/** A new account's sign-in fields, password already hashed. */
async function loginFields(fd: FormData, t: Dict) {
  return {
    email: loginId(fd),
    password_hash: await bcrypt.hash(passwordField(fd), 12),
    role: oneOf(fd, "role", ["admin", "staff"] as const, t.field.role),
    lang: oneOf(fd, "lang", langs, t.lang),
  };
}

export async function createUser(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  return handle(async (t) => {
    const name = text(fd, "name", { required: true, label: t.field.name })!;
    await sql`insert into users ${sql({ ...(await loginFields(fd, t)), name })}`;
    refresh();
    return fill(t.ok.userCreated, { name });
  });
}

export async function updateUser(_: FormState, fd: FormData): Promise<FormState> {
  const me = await requireAdmin();
  return handle(async (t) => {
    const userId = id(fd);
    const role = oneOf(fd, "role", ["admin", "staff"] as const, t.field.role);
    const lang = oneOf(fd, "lang", langs, t.lang);
    const active = checked(fd, "active");
    if (userId === me.id && (role !== "admin" || !active)) {
      throw new InputError("ownAdmin");
    }
    const newPassword = String(fd.get("password") ?? "");
    const [before] = await sql<{ name: string; role: string; active: boolean }[]>`select name, role, active from users where id = ${userId}`;
    if (!before) throw new InputError("missing");
    const diff = changes({ role: before.role, active: before.active }, { role, active });
    if (newPassword) diff.password_reset = true;
    if (Object.keys(diff).length) await audit(sql, me.id, "user_changed", before.name, diff);
    await sql`update users set role = ${role}, lang = ${lang}, active = ${active} where id = ${userId}`;
    if (!active) await endAllSessions(userId);
    if (newPassword) {
      await sql`update users set password_hash = ${await bcrypt.hash(passwordField(fd), 12)} where id = ${userId}`;
      if (userId !== me.id) await endAllSessions(userId);
    }
    refresh();
  });
}
