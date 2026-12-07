import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/gestion/auth";
import { mad, monthLabel, monthName, monthRange, monthOf, parseMonth, pct, qty, shiftMonth, today, weekdayName } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import { getDashboard, getSalesTiming, getStaffSales } from "@/lib/gestion/queries";
import { Empty, PageHeader, Section, Stat } from "../../../_components/ui";
import { Breakdown } from "../breakdown";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.salesReport };
}

/** The till's sales for a year, month by month; ?month=YYYY-MM narrows it to one month (the report sent to the manager). */
export default async function SalesReportPage({ searchParams }: PageProps<"/gestion/admin/sales-report">) {
  await requireAdmin();
  const sp = await searchParams;
  const month = sp.month ? parseMonth(sp.month) : null;
  const raw = Number(month ? month.slice(0, 4) : sp.year);
  const thisYear = Number(today().slice(0, 4));
  const year = Number.isInteger(raw) && raw > 2000 && raw < 2100 ? raw : thisYear;
  const m = month ? Number(month.slice(5)) : undefined;
  const range = month ? monthRange(month) : { from: `${year}-01-01`, to: `${year}-12-31` };
  const [d, timing, staff, lang, t] = await Promise.all([getDashboard(year, m), getSalesTiming(year, m), getStaffSales(range.from, range.to), getLang(), getT()]);

  const rows = m ? [d.months[m - 1]] : d.months;
  const sum = (k: "revenue" | "cogs" | "expenses" | "payroll" | "items" | "losses") => rows.reduce((s, r) => s + r[k], 0);
  const monthLink = (to: string) => (
    <Link href={`/gestion/admin/sales-report?month=${to}`} className="g-btn g-btn-sm g-btn-ghost">
      {monthName(Number(to.slice(5)), lang)}
    </Link>
  );
  const revenue = sum("revenue");
  const gross = revenue - sum("cogs");
  const costs = sum("expenses") + sum("payroll") + sum("losses");
  const net = gross - costs;
  const items = sum("items");

  return (
    <>
      <PageHeader title={m ? `${t.nav.salesReport} — ${monthName(m, lang)} ${year}` : t.nav.salesReport} sub={m ? t.dash.monthSub : t.dash.sub}>
        <nav className="flex flex-wrap gap-1" aria-label={t.common.year}>
          {d.years.map((y) => (
            <Link
              key={y}
              href={`/gestion/admin/sales-report?year=${y}`}
              className={`g-btn g-btn-sm ${y === year && !m ? "" : "g-btn-ghost"}`}
              aria-current={y === year && !m ? "page" : undefined}
            >
              {y}
            </Link>
          ))}
        </nav>
        {month && (
          <nav className="flex flex-wrap gap-1" aria-label={t.common.month}>
            ‹ {monthLink(shiftMonth(month, -1))}
            {month !== monthOf() && <>{monthLink(shiftMonth(month, 1))} ›</>}
          </nav>
        )}
      </PageHeader>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-7">
        <Stat label={t.common.revenueMad} value={mad(revenue)} />
        <Stat label={t.common.grossProfitMad} value={mad(gross)} note={fill(t.dash.marginNote, { pct: revenue ? pct(gross / revenue) : "—" })} />
        <Stat label={t.dash.expensesMad} value={mad(sum("expenses"))} />
        <Stat label={t.dash.payrollMad} value={mad(sum("payroll"))} />
        <Stat label={t.dash.lossesMad} value={mad(sum("losses"))} tone={sum("losses") > 0 ? "bad" : undefined} />
        <Stat
          label={t.dash.netMad}
          value={mad(net)}
          tone={net < 0 ? "bad" : "good"}
          note={fill(t.dash.marginNote, { pct: revenue ? pct(net / revenue) : "—" })}
        />
        <Stat label={t.dash.itemsSold} value={qty(items)} note={items ? fill(t.dash.avgPerItem, { amount: mad(revenue / items) }) : undefined} />
      </div>

      <Section title={t.dash.rightNow}>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label={t.common.stockValueMad} value={mad(d.now.stock_value)} />
          <Stat label={t.dash.customersOwe} value={mad(d.now.customers_owe)} tone={d.now.customers_owe > 0 ? "bad" : undefined} />
          <Stat label={t.dash.oweSuppliers} value={mad(d.now.owe_suppliers)} tone={d.now.owe_suppliers > 0 ? "bad" : undefined} />
          <Stat label={t.common.toReorder} value={d.now.to_reorder} tone={d.now.to_reorder ? "bad" : undefined} />
        </div>
      </Section>

      {!m && (
        <Section title={fill(t.dash.byMonth, { year })}>
          <div className="g-table-wrap">
            <table className="g-table">
              <thead>
                <tr>
                  <th>{t.common.month}</th>
                  <th className="num">{t.common.revenue}</th>
                  <th className="num">{t.dash.cogs}</th>
                  <th className="num">{t.dash.grossProfit}</th>
                  <th className="num">{t.dash.expenses}</th>
                  <th className="num">{t.dash.payroll}</th>
                  <th className="num">{t.dash.losses}</th>
                  <th className="num">{t.dash.netProfit}</th>
                  <th className="num">{t.dash.items}</th>
                </tr>
              </thead>
              <tbody>
                {d.months.map((m) => {
                  const mNet = m.revenue - m.cogs - m.expenses - m.payroll - m.losses;
                  const empty = !m.revenue && !m.expenses && !m.payroll && !m.losses;
                  return (
                    <tr key={m.m} className={empty ? "g-muted" : ""}>
                      <td>
                          <Link href={`/gestion/admin/sales-report?month=${year}-${String(m.m).padStart(2, "0")}`} className="underline underline-offset-4">
                            {monthName(m.m, lang)}
                          </Link>
                        </td>
                      <td className="num">{mad(m.revenue)}</td>
                      <td className="num">{mad(m.cogs)}</td>
                      <td className="num">{mad(m.revenue - m.cogs)}</td>
                      <td className="num">{mad(m.expenses)}</td>
                      <td className="num">{mad(m.payroll)}</td>
                      <td className="num">{mad(m.losses)}</td>
                      <td className={`num font-medium ${mNet < 0 ? "g-neg" : ""}`}>{mad(mNet)}</td>
                      <td className="num">{qty(m.items)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td>{t.common.total}</td>
                  <td className="num">{mad(revenue)}</td>
                  <td className="num">{mad(sum("cogs"))}</td>
                  <td className="num">{mad(gross)}</td>
                  <td className="num">{mad(sum("expenses"))}</td>
                  <td className="num">{mad(sum("payroll"))}</td>
                  <td className="num">{mad(sum("losses"))}</td>
                  <td className={`num ${net < 0 ? "g-neg" : ""}`}>{mad(net)}</td>
                  <td className="num">{qty(items)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Section>
      )}

      <div className="grid gap-x-6 lg:grid-cols-3">
        <Breakdown title={t.dash.byChannel} rows={d.byChannel} />
        <Breakdown title={t.dash.byCategory} rows={d.byCategory} />
        <Breakdown title={t.dash.expByCategory} rows={d.byExpense} />
      </div>

      <div>
        <div className="grid gap-x-6 lg:grid-cols-2">
          <Breakdown
            title={fill(t.dash.byHour, { year: month ? monthLabel(month, lang) : year })}
            rows={timing.byHour.map((r) => ({ label: `${String(r.h).padStart(2, "0")}h · ${fill(t.dash.tickets, { n: r.tickets })}`, amount: r.amount }))}
          />
          <Breakdown
            title={fill(t.dash.byWeekday, { year: month ? monthLabel(month, lang) : year })}
            rows={timing.byWeekday.map((r) => ({ label: `${weekdayName(r.d, lang)} · ${fill(t.dash.tickets, { n: r.tickets })}`, amount: r.amount }))}
          />
        </div>
        <p className="g-muted mt-3 text-xs">{t.dash.hourHint}</p>
      </div>

      <Section title={fill(t.dash.byStaff, { period: month ? monthLabel(month, lang) : year })}>
        {staff.length ? (
          <div className="g-table-wrap">
            <table className="g-table">
              <thead>
                <tr>
                  <th>{t.dash.seller}</th>
                  <th className="num">{t.weekly.sales}</th>
                  <th className="num">{t.common.revenue}</th>
                  <th className="num">{t.weekly.avgTicket}</th>
                  <th className="num">{t.dash.returnsMade}</th>
                  <th className="num">{t.dash.onCredit}</th>
                </tr>
              </thead>
              <tbody>
                {staff.map((u) => (
                  <tr key={u.id ?? 0}>
                    <td>{u.name ?? <span className="g-muted">{t.dash.unknownSeller}</span>}</td>
                    <td className="num">{u.tickets}</td>
                    <td className="num">{mad(u.revenue)}</td>
                    <td className="num">{u.tickets ? mad(u.revenue / u.tickets) : "—"}</td>
                    <td className={`num ${u.returns > 0 ? "g-neg" : ""}`}>{mad(u.returns)}</td>
                    <td className="num">{u.on_credit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{t.common.nothingYet}</Empty>
        )}
      </Section>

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
          <Empty>{m ? t.dash.noSalesInMonth : fill(t.dash.noSalesIn, { year })}</Empty>
        )}
      </Section>
    </>
  );
}
