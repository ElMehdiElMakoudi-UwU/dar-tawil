import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/gestion/auth";
import { mad, monthName, monthOf, parseMonth, pct, qty, shiftMonth } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import { getDashboard } from "@/lib/gestion/queries";
import { Empty, PageHeader, Section, Stat } from "../../../_components/ui";
import { Breakdown } from "../breakdown";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.monthReport };
}

/** One month (the current one by default) on a single page: the report sent to the manager. */
export default async function MonthReportPage({ searchParams }: PageProps<"/gestion/admin/report">) {
  await requireAdmin();
  const month = parseMonth((await searchParams).month);
  const [y, m] = month.split("-").map(Number);
  const [d, lang, t] = await Promise.all([getDashboard(y, m), getLang(), getT()]);

  const row = d.months[m - 1];
  const gross = row.revenue - row.cogs;
  const net = gross - row.expenses - row.payroll - row.losses;
  const nav = (by: number) => `/gestion/admin/report?month=${shiftMonth(month, by)}`;

  return (
    <>
      <PageHeader title={`${t.nav.monthReport} — ${monthName(m, lang)} ${y}`} sub={t.dash.monthSub}>
        <nav className="flex flex-wrap gap-1">
          <Link href={nav(-1)} className="g-btn g-btn-sm g-btn-ghost">
            ‹ {monthName(Number(shiftMonth(month, -1).slice(5)), lang)}
          </Link>
          {month !== monthOf() && (
            <Link href={nav(1)} className="g-btn g-btn-sm g-btn-ghost">
              {monthName(Number(shiftMonth(month, 1).slice(5)), lang)} ›
            </Link>
          )}
        </nav>
      </PageHeader>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-7">
        <Stat label={t.common.revenueMad} value={mad(row.revenue)} />
        <Stat label={t.common.grossProfitMad} value={mad(gross)} note={fill(t.dash.marginNote, { pct: row.revenue ? pct(gross / row.revenue) : "—" })} />
        <Stat label={t.dash.expensesMad} value={mad(row.expenses)} />
        <Stat label={t.dash.payrollMad} value={mad(row.payroll)} />
        <Stat label={t.dash.lossesMad} value={mad(row.losses)} tone={row.losses > 0 ? "bad" : undefined} />
        <Stat
          label={t.dash.netMad}
          value={mad(net)}
          tone={net < 0 ? "bad" : "good"}
          note={fill(t.dash.marginNote, { pct: row.revenue ? pct(net / row.revenue) : "—" })}
        />
        <Stat label={t.dash.itemsSold} value={qty(row.items)} note={row.items ? fill(t.dash.avgPerItem, { amount: mad(row.revenue / row.items) }) : undefined} />
      </div>

      <Section title={t.dash.rightNow}>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label={t.common.stockValueMad} value={mad(d.now.stock_value)} />
          <Stat label={t.dash.customersOwe} value={mad(d.now.customers_owe)} tone={d.now.customers_owe > 0 ? "bad" : undefined} />
          <Stat label={t.dash.oweSuppliers} value={mad(d.now.owe_suppliers)} tone={d.now.owe_suppliers > 0 ? "bad" : undefined} />
          <Stat label={t.common.toReorder} value={d.now.to_reorder} tone={d.now.to_reorder ? "bad" : undefined} />
        </div>
      </Section>

      <div className="grid gap-x-6 lg:grid-cols-3">
        <Breakdown title={t.dash.byChannel} rows={d.byChannel} />
        <Breakdown title={t.dash.byCategory} rows={d.byCategory} />
        <Breakdown title={t.dash.expByCategory} rows={d.byExpense} />
      </div>

      <Section title={t.dash.bestSellers}>
        {d.topProducts.length ? (
          <div className="g-table-wrap">
            <table className="g-table">
              <thead>
                <tr>
                  <th>{t.common.product}</th>
                  <th className="num">{t.common.qty}</th>
                  <th className="num">{t.common.revenue}</th>
                  <th className="num">{t.common.profit}</th>
                  <th className="num">{t.common.margin}</th>
                </tr>
              </thead>
              <tbody>
                {d.topProducts.map((p) => (
                  <tr key={p.label}>
                    <td>{p.label}</td>
                    <td className="num">
                      {qty(p.qty)} <span className="g-muted text-xs">{p.unit}</span>
                    </td>
                    <td className="num">{mad(p.revenue)}</td>
                    <td className={`num ${p.profit < 0 ? "g-neg" : ""}`}>{mad(p.profit)}</td>
                    <td className="num">{p.revenue ? pct(p.profit / p.revenue) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{t.dash.noSalesInMonth}</Empty>
        )}
      </Section>
    </>
  );
}
