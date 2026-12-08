import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/gestion/auth";
import { addDays } from "@/lib/gestion/bilan";
import { dateLabel, mad, monthLabel, monthOf, monthRange, pct, qty, today } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import { todoItems } from "@/lib/gestion/attention";
import { getUnexplainedGaps } from "@/lib/gestion/controls";
import { getAttention, getMonthlyTarget, getOpenOrders, getProducts, getSales, getSalesTotals, getTodaySummary } from "@/lib/gestion/queries";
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
  const monthDays = monthRange(monthOf(day));
  const [summary, sales, products, open, att, gaps, target, monthSales] = await Promise.all([
    getTodaySummary(day),
    getSales(monthOf(day)),
    getProducts({ activeOnly: true }),
    getOpenOrders(),
    getAttention(),
    getUnexplainedGaps(),
    getMonthlyTarget(),
    getSalesTotals(monthDays.from, day),
  ]);
  // Month-to-date against the target, as of the day shown: where an even pace would be by now, and where this pace ends.
  const dayOfMonth = Number(day.slice(8));
  const daysInMonth = Number(monthDays.to.slice(8));
  const done = monthSales.revenue;
  const expected = target ? (target * dayOfMonth) / daysInMonth : 0;
  const todays = sales.filter((s) => s.date === day);
  const low = products.filter((p) => p.in_stock <= p.reorder_level);
  // Includes late ones: still to be handed over.
  const dueOrders = day === now ? open.filter((o) => o.due_date <= day) : [];

  // What the manager should deal with, as of now (whatever day is shown below).
  const todo = todoItems(att, gaps, low.length, t, lang);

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
        {summary.discount > 0 && <Stat label={t.today.discountsToday} value={mad(summary.discount)} note={t.cur} />}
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

      {target && (
        <Section title={`${t.weekly.progressTitle} · ${monthLabel(monthOf(day), lang)}`}>
          <div className="g-card">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-lg font-medium">{fill(t.weekly.progress, { done: mad(done), target: mad(target) })}</span>
              <span className="tabular-nums">{pct(done / target)}</span>
            </div>
            <div
              className="relative mt-3 h-2.5 rounded-full bg-[var(--color-brou-clair)]"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={target}
              aria-valuenow={Math.round(done)}
              aria-label={t.weekly.progressTitle}
            >
              <div className={`h-full rounded-full ${done >= expected ? "bg-[var(--g-good)]" : "bg-[var(--color-or)]"}`} style={{ width: `${Math.min(done / target, 1) * 100}%` }} />
              {/* Where an even pace would be by this day. */}
              <div className="absolute -top-1 h-[18px] w-0.5 bg-[var(--g-soft)]" style={{ insetInlineStart: `${(expected / target) * 100}%` }} />
            </div>
            <p className="g-muted mt-3 text-sm">
              <span className={done < expected ? "g-neg" : ""}>
                {fill(done >= expected ? t.weekly.ahead : t.weekly.behind, { amount: mad(Math.abs(done - expected)) })}
              </span>
              {" · "}
              {fill(t.weekly.pace, { projected: mad((done / dayOfMonth) * daysInMonth) })}
            </p>
          </div>
        </Section>
      )}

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
