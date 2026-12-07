import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/gestion/auth";
import { addDays } from "@/lib/gestion/bilan";
import { dateLabel, dayLabel, mad, monthOf, qty, today } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import { getUnexplainedGaps } from "@/lib/gestion/controls";
import { getAttention, getOpenOrders, getProducts, getSales, getTodaySummary } from "@/lib/gestion/queries";
import { Empty, PageHeader, Section, Stat } from "../_components/ui";
import { OrderCard } from "./orders/order-card";
import { OrdersTable } from "./sales/orders-table";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.today };
}

export default async function TodayPage({ searchParams }: PageProps<"/gestion">) {
  const user = await requireUser();
  // Staff have no dashboard: they land on the till.
  if (user.role !== "admin") redirect("/gestion/pos");
  const [lang, t] = await Promise.all([getLang(), getT()]);
  const now = today();
  const { day: picked } = await searchParams;
  // Any past day via ?day=YYYY-MM-DD; with none (or a bad one), today.
  const day = typeof picked === "string" && /^\d{4}-\d{2}-\d{2}$/.test(picked) && !Number.isNaN(Date.parse(picked)) && picked <= now ? picked : now;
  const [summary, sales, products, open, att, gaps] = await Promise.all([
    getTodaySummary(day),
    getSales(monthOf(day)),
    getProducts({ activeOnly: true }),
    getOpenOrders(),
    getAttention(),
    getUnexplainedGaps(),
  ]);
  const todays = sales.filter((s) => s.date === day);
  const low = products.filter((p) => p.in_stock <= p.reorder_level);
  // Includes late ones: still to be handed over.
  const dueOrders = day === now ? open.filter((o) => o.due_date <= day) : [];

  // What the manager should deal with, as of now (whatever day is shown below).
  const todo: { href: string; text: string; bad?: boolean }[] = [
    ...(att.late ? [{ href: "/gestion/orders", text: fill(t.today.attLate, { n: att.late }), bad: true }] : []),
    ...(att.short.days ? [{ href: "/gestion/admin/cash", text: fill(t.today.attShort, { n: att.short.days, amount: mad(att.short.amount) }), bad: true }] : []),
    ...(att.uncounted.length ? [{ href: "/gestion/admin/cash", text: fill(t.today.attUncounted, { days: att.uncounted.map((d) => dayLabel(d, lang)).join(", ") }) }] : []),
    ...gaps.map((g) => ({ href: `/gestion/stock-control/${g.id}`, text: fill(t.today.attGaps, { label: g.label, n: g.n }), bad: true })),
    ...(att.debtors ? [{ href: "/gestion/customers", text: fill(t.today.attDebt, { n: att.debtors, amount: mad(att.old_debt) }) }] : []),
    ...(att.unpaid_purchases ? [{ href: "/gestion/admin/purchases", text: fill(t.today.attPurchases, { n: att.unpaid_purchases, amount: mad(att.unpaid_purchases_total) }) }] : []),
    ...(low.length ? [{ href: "/gestion/stock", text: fill(t.today.attLow, { n: low.length }) }] : []),
  ];

  return (
    <>
      <PageHeader title={fill(t.today.hello, { name: user.name.split(" ")[0] })} sub={dateLabel(day, lang)}>
        <Link className="g-btn g-btn-ghost g-btn-sm" href={`/gestion?day=${addDays(day, -1)}`} aria-label={t.common.prevDay}>
          ‹
        </Link>
        {day < now && (
          <Link className="g-btn g-btn-ghost g-btn-sm" href={`/gestion?day=${addDays(day, 1)}`} aria-label={t.common.nextDay}>
            ›
          </Link>
        )}
        <form method="get" className="flex items-center gap-2">
          <input type="date" name="day" defaultValue={day} max={now} className="g-input" aria-label={t.common.date} required />
          <button type="submit" className="g-btn g-btn-ghost">
            {t.period.show}
          </button>
        </form>
        <Link href="/gestion/pos" className="g-btn">
          {t.nav.till}
        </Link>
      </PageHeader>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t.today.salesToday} value={`${mad(summary.total)}`} note={t.cur} />
        <Stat label={t.common.orders} value={summary.orders} note={fill(t.today.lines, { n: summary.lines })} />
        <Stat label={t.today.unpaidToday} value={mad(summary.unpaid)} tone={summary.unpaid > 0 ? "bad" : undefined} note={t.cur} />
        <Stat label={t.common.toReorder} value={low.length} tone={low.length ? "bad" : undefined} />
      </div>

      <Section title={t.today.attention}>
        {todo.length ? (
          <ul className="g-card divide-y divide-[var(--g-line)]">
            {todo.map((i) => (
              <li key={i.text}>
                <Link href={i.href} className={`block py-2 hover:underline ${i.bad ? "g-neg" : ""}`}>
                  {i.text} →
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>{t.today.allClear}</Empty>
        )}
      </Section>

      {dueOrders.length > 0 && (
        <Section
          title={t.prep.todayTitle}
          aside={
            <Link href="/gestion/orders" className="text-sm underline-offset-2 hover:underline">
              {t.prep.seeAll}
            </Link>
          }
        >
          <div className="grid gap-3 lg:grid-cols-2">
            {dueOrders.map((o) => (
              <OrderCard key={o.id} o={o} late={o.due_date < day} isAdmin={user.role === "admin"} />
            ))}
          </div>
        </Section>
      )}

      <Section title={t.today.todaysOrders}>
        {todays.length ? <OrdersTable rows={todays} isAdmin={user.role === "admin"} /> : <Empty>{t.today.noSales}</Empty>}
      </Section>

      {low.length > 0 && (
        <Section title={t.today.runningLow}>
          <div className="g-table-wrap">
            <table className="g-table">
              <thead>
                <tr>
                  <th>{t.common.product}</th>
                  <th className="num">{t.common.inStock}</th>
                  <th className="num">{t.common.reorderAt}</th>
                </tr>
              </thead>
              <tbody>
                {low.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.name} <span className="g-muted">· {p.sku}</span>
                    </td>
                    <td className="num g-neg">{qty(p.in_stock)}</td>
                    <td className="num">{qty(p.reorder_level)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}
    </>
  );
}
