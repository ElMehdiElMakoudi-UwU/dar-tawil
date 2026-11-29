import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { requireAdmin } from "@/lib/gestion/auth";
import { addDays, daysBetween } from "@/lib/gestion/bilan";
import { chargeTotals, monthlyAverages, MONTH_DAYS } from "@/lib/gestion/charges";
import { dateLabel, mad, monthLabel, monthOf, monthRange, pct, qty, shiftMonth, today } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import { getChargeMonths, getCharges, getFirstSaleDate, getMarginProducts, getSalesRevenue, getStaffMonthly, type MarginProduct } from "@/lib/gestion/queries";
import { Empty, Field, PageHeader, Section, Stat } from "../../../_components/ui";
import { BreakEvenChart, Meter } from "../charts";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.breakEven };
}

const windows = ["1", "3", "6", "12"] as const;

/** A search param as one string: the last value when it repeats (hidden default + checkbox). */
const last = (v: string | string[] | undefined) => (Array.isArray(v) ? v[v.length - 1] : v);

/** One way an article is sold, at its catalog price and cost. */
type Item = { label: ReactNode; unit: string; price: number; cost: number };

function itemsOf(p: MarginProduct): Item[] {
  const items: Item[] = p.variants.length
    ? p.variants.map((v) => ({ label: v.label, unit: "", price: v.price, cost: p.unit_cost * v.weight }))
    : [{ label: null, unit: p.unit, price: p.price, cost: p.unit_cost }];
  if (p.alt_unit && p.alt_price != null && p.alt_factor != null) {
    items.push({ label: p.alt_unit, unit: p.alt_unit, price: p.alt_price, cost: p.unit_cost * p.alt_factor });
  }
  return items;
}

/**
 * Break-even from the charges register: fixed charges a month (plus the
 * staff's salaries) over the margin on variable cost — the products'
 * margin, from the sales typed in or the catalog, less the variable charges.
 */
export default async function BreakEvenPage({ searchParams }: PageProps<"/gestion/admin/break-even">) {
  await requireAdmin();
  const sp = await searchParams;
  const months = (windows as readonly string[]).includes(last(sp.months) ?? "") ? last(sp.months)! : "3";
  const rawDays = Number(last(sp.days));
  const openDays = Number.isInteger(rawDays) && rawDays >= 1 && rawDays <= 31 ? rawDays : 26;
  const withStaff = last(sp.staff) !== "0";
  const basis = last(sp.basis) === "catalog" ? "catalog" : "sales";

  const end = today();
  const [charges, staff, firstSale, lang, t] = await Promise.all([getCharges(), getStaffMonthly(), getFirstSaleDate(), getLang(), getT()]);
  // A rolling window ending today; a shop younger than it starts at its first sale.
  let from = addDays(end, -Math.round(Number(months) * MONTH_DAYS) + 1);
  if (firstSale && firstSale > from && firstSale <= end) from = firstSale;
  const days = daysBetween(from, end);
  const month = monthOf(end);
  // Monthly charges (ads…) at their average over the reference months.
  const [products, monthSales, chargeMonths] = await Promise.all([
    getMarginProducts(from, end),
    getSalesRevenue(monthRange(month).from, end),
    getChargeMonths(shiftMonth(month, -(Number(months) - 1)), month),
  ]);

  /* ── the numbers ─────────────────────────────────────────────── */

  const totals = chargeTotals(charges);
  const staffCost = withStaff ? staff.amount : 0;
  const monthlyCost = monthlyAverages(charges, chargeMonths).total;
  const fixed = totals.fixed + monthlyCost + staffCost;
  const varRate = totals.variableRate;

  const revenue = products.reduce((s, p) => s + p.revenue, 0);
  const cogs = products.reduce((s, p) => s + p.cogs, 0);
  const catalog = products
    .filter((p) => p.active)
    .flatMap(itemsOf)
    .filter((i) => i.price > 0);
  const catalogRate = catalog.length ? catalog.reduce((s, i) => s + (i.price - i.cost) / i.price, 0) / catalog.length : null;
  const fromSales = basis === "sales" && revenue > 0;
  const grossRate = fromSales ? (revenue - cogs) / revenue : catalogRate;
  const mcvRate = grossRate != null ? grossRate - varRate : null;

  const breakEven = mcvRate != null && mcvRate > 0 ? fixed / mcvRate : null;
  const perDay = breakEven != null ? breakEven / openDays : null;
  const avg = revenue > 0 ? (revenue / days) * MONTH_DAYS : 0;
  const safety = breakEven != null && avg > 0 ? avg - breakEven : null;
  const result = mcvRate != null && avg > 0 ? avg * mcvRate - fixed : null;

  let pointMort: string;
  if (fixed === 0) pointMort = t.breakEven.noCharges;
  else if (breakEven == null) pointMort = t.breakEven.noMargin;
  else if (!avg) pointMort = t.breakEven.pointMortNoSales;
  else if (breakEven <= avg) pointMort = fill(t.breakEven.pointMortDay, { n: Math.max(1, Math.ceil((breakEven / avg) * openDays)) });
  else pointMort = fill(t.breakEven.pointMortNever, { amount: mad(breakEven - avg) });

  // This month so far, against the threshold.
  const dim = Number(monthRange(month).to.slice(8));
  const daysLeft = dim - Number(end.slice(8)) + 1;
  const openLeft = Math.max(1, Math.round((daysLeft * openDays) / dim));
  const monthLeft = breakEven != null ? breakEven - monthSales : null;

  const alone = (i: Item) => {
    const unit = i.price * (1 - varRate) - i.cost;
    return unit > 0 && fixed > 0 ? fixed / unit : null;
  };

  return (
    <>
      <PageHeader title={t.nav.breakEven} sub={t.breakEven.sub}>
        <Link href="/gestion/admin/charges" className="g-btn g-btn-ghost g-btn-sm">
          {t.breakEven.addCharges}
        </Link>
      </PageHeader>

      <form method="get" className="g-panel mb-6 flex flex-wrap items-end gap-3">
        <Field label={t.breakEven.basis}>
          <select name="basis" className="g-input" defaultValue={basis}>
            <option value="sales">{t.breakEven.basisSales}</option>
            <option value="catalog">{t.breakEven.basisCatalog}</option>
          </select>
        </Field>
        <Field label={t.breakEven.window}>
          <select name="months" className="g-input" defaultValue={months}>
            {windows.map((w) => (
              <option key={w} value={w}>
                {t.breakEven.windows[w]}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t.breakEven.openDays}>
          <input className="g-input w-24" name="days" type="number" min={1} max={31} defaultValue={openDays} />
        </Field>
        <label className="flex items-center gap-2 pb-2.5">
          <input type="hidden" name="staff" value="0" />
          <input type="checkbox" name="staff" value="1" defaultChecked={withStaff} className="size-4 accent-[var(--color-accent)]" />
          {t.breakEven.includeStaff}
        </label>
        <button className="g-btn">{t.breakEven.compute}</button>
      </form>

      {fixed === 0 && (
        <div className="g-panel mb-6 max-w-xl">
          <p className="text-sm">{t.breakEven.noCharges}</p>
          <Link href="/gestion/admin/charges" className="g-btn mt-3">
            {t.breakEven.addCharges}
          </Link>
        </div>
      )}
      {basis === "sales" && !fromSales && <p className="g-muted mb-4 text-sm">{t.breakEven.noSales}</p>}
      {grossRate == null && <p className="mb-4 text-sm text-[var(--g-bad)]">{t.breakEven.noProducts}</p>}
      {mcvRate != null && mcvRate <= 0 && <p className="mb-4 text-sm text-[var(--g-bad)]">{t.breakEven.noMargin}</p>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t.breakEven.kpiFixed} value={mad(fixed)} note={fill(t.breakEven.kpiFixedNote, { charges: mad(totals.fixed), monthly: mad(monthlyCost), staff: mad(staffCost) })} />
        <Stat
          label={t.breakEven.kpiGross}
          value={pct(grossRate)}
          note={fromSales ? fill(t.breakEven.kpiGrossSales, { amount: mad(revenue) }) : fill(t.breakEven.kpiGrossCatalog, { n: catalog.length })}
        />
        <Stat label={t.breakEven.kpiVariable} value={pct(varRate)} note={t.breakEven.kpiVariableNote} />
        <Stat label={t.breakEven.kpiMcv} value={pct(mcvRate)} note={t.breakEven.kpiMcvNote} tone={mcvRate != null && mcvRate <= 0 ? "bad" : undefined} />
      </div>

      <Section title={t.breakEven.chartTitle}>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <div className="space-y-3">
            <Stat label={t.breakEven.kpiBreakEven} value={breakEven != null ? mad(breakEven) : "—"} note={t.breakEven.kpiBreakEvenNote} />
            <Stat label={t.breakEven.kpiPerDay} value={perDay != null ? mad(perDay) : "—"} note={fill(t.breakEven.kpiPerDayNote, { n: openDays })} />
            <Stat label={t.breakEven.kpiPointMort} value={<span className="text-base sm:text-lg">{pointMort}</span>} />
          </div>
          <div className="g-card min-w-0 lg:col-span-2">
            <p className="g-muted mb-3 text-sm">{t.breakEven.chartSub}</p>
            <BreakEvenChart
              fixed={fixed}
              rate={mcvRate ?? 0}
              revenue={avg}
              labels={{
                axis: t.breakEven.axis,
                revenue: t.bilan.lineRevenue,
                costs: t.breakEven.lineCosts,
                fixed: t.breakEven.fixedLine,
                breakEven: t.breakEven.markBreakEven,
                actual: t.breakEven.markActual,
                net: t.breakEven.net,
                cur: t.cur,
              }}
            />
          </div>
        </div>
      </Section>

      <Section title={fill(t.breakEven.monthTitle, { month: monthLabel(month, lang) })}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="g-card sm:col-span-2">
            <p className="mb-2 text-xl font-medium tabular-nums">{breakEven ? pct(monthSales / breakEven) : "—"}</p>
            <Meter value={monthSales} target={breakEven ?? 0} />
            <p className="g-muted mt-2 text-xs">{fill(t.breakEven.monthText, { done: mad(monthSales), target: breakEven != null ? mad(breakEven) : "—" })}</p>
            {monthLeft != null && fixed > 0 && (
              <p className="mt-2 text-sm">
                {monthLeft <= 0
                  ? fill(t.breakEven.monthReached, { pct: pct(mcvRate) })
                  : fill(t.breakEven.monthLeft, { amount: mad(monthLeft), perDay: mad(monthLeft / openLeft) })}
              </p>
            )}
          </div>
          <Stat
            label={t.breakEven.kpiAvg}
            value={avg ? mad(avg) : "—"}
            note={fill(t.breakEven.kpiAvgNote, { from: dateLabel(from, lang), to: dateLabel(end, lang) })}
          />
          <Stat
            label={t.breakEven.kpiSafety}
            value={safety != null ? mad(safety) : "—"}
            tone={safety != null ? (safety < 0 ? "bad" : "good") : undefined}
            note={safety != null && avg ? fill(t.breakEven.kpiSafetyNote, { pct: pct(safety / avg) }) : undefined}
          />
          <Stat
            label={t.breakEven.kpiResult}
            value={result != null ? mad(result) : "—"}
            tone={result != null ? (result < 0 ? "bad" : "good") : undefined}
            note={t.breakEven.kpiResultNote}
          />
        </div>
      </Section>

      <Section title={t.breakEven.productsTitle}>
        <p className="g-muted mb-3 max-w-3xl text-sm">{t.breakEven.productsSub}</p>
        {products.length ? (
          <div className="g-table-wrap">
            <table className="g-table">
              <thead>
                <tr>
                  <th>{t.breakEven.colItem}</th>
                  <th className="num">{t.common.price}</th>
                  <th className="num">{t.common.cost}</th>
                  <th className="num">{t.breakEven.colMargin}</th>
                  <th className="num">{t.breakEven.colRate}</th>
                  <th className="num">{t.breakEven.colMcv}</th>
                  <th className="num">{t.breakEven.colAlone}</th>
                  <th className="num">{t.breakEven.colRevenue}</th>
                  <th className="num">{t.breakEven.colShare}</th>
                </tr>
              </thead>
              <tbody>
                {products.flatMap((p) => {
                  const items = itemsOf(p);
                  return items.map((i, n) => {
                    const margin = i.price - i.cost;
                    const mcv = i.price * (1 - varRate) - i.cost;
                    const need = alone(i);
                    return (
                      <tr key={`${p.id}-${n}`}>
                        <td className="min-w-48">
                          {n === 0 || !i.label ? <span className={p.active ? "font-medium" : "g-muted"}>{p.name}</span> : null}
                          {i.label && (
                            <span className={n === 0 ? "g-muted" : "g-muted ps-3"}>
                              {n === 0 ? " · " : ""}
                              {i.label}
                            </span>
                          )}
                          {n === 0 && !p.unit_cost && <div className="text-xs text-[var(--g-bad)]">{t.breakEven.noCost}</div>}
                        </td>
                        <td className="num">{mad(i.price)}</td>
                        <td className="num">{mad(i.cost)}</td>
                        <td className={`num ${margin < 0 ? "g-neg" : ""}`}>{mad(margin)}</td>
                        <td className="num">{i.price > 0 ? pct(margin / i.price) : "—"}</td>
                        <td className={`num ${mcv < 0 ? "g-neg" : ""}`}>{mad(mcv)}</td>
                        <td className="num whitespace-nowrap">{need != null ? `${qty(Math.ceil(need))}${i.unit ? ` ${i.unit}` : ""}` : "—"}</td>
                        {n === 0 && (
                          <>
                            <td className="num" rowSpan={items.length}>
                              {p.revenue ? mad(p.revenue) : "—"}
                            </td>
                            <td className="num" rowSpan={items.length}>
                              {revenue && p.revenue ? pct(p.revenue / revenue) : "—"}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  });
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{t.breakEven.noProducts}</Empty>
        )}
      </Section>

      <p className="g-muted mt-8 max-w-3xl text-xs">{t.breakEven.method}</p>
    </>
  );
}
