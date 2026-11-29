import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { requireAdmin } from "@/lib/gestion/auth";
import { addDays } from "@/lib/gestion/bilan";
import { appliesIn, crossingDay, FALLBACK_MONTHS, monthFigures, monthlyAmount, monthlyFor, type MonthFigures } from "@/lib/gestion/charges";
import { dateLabel, dayLabel, mad, monthLabel, monthOf, monthRange, parseMonth, pct, qty, shiftMonth, today } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import { getChargeMonths, getCharges, getDailyRevenue, getMarginProducts, getMonthlySales, getStaffByMonth, type MarginProduct } from "@/lib/gestion/queries";
import { Empty, Field, MonthNav, PageHeader, Section, Stat } from "../../../_components/ui";
import { BreakEvenChart, Meter } from "../charts";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.breakEven };
}

/** How many months the month-by-month table shows, ending at the chosen one. */
const HISTORY = 12;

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
 * The break-even of one month: the charges in force that month (fixed ones,
 * that month's monthly charges, the staff, the variable rates) over the
 * margin of what was sold in it. Every month can be picked; the 12 months up
 * to it are laid out side by side.
 */
export default async function BreakEvenPage({ searchParams }: PageProps<"/gestion/admin/break-even">) {
  await requireAdmin();
  const sp = await searchParams;
  const month = parseMonth(last(sp.month));
  const rawDays = Number(last(sp.days));
  const openDays = Number.isInteger(rawDays) && rawDays >= 1 && rawDays <= 31 ? rawDays : 26;
  const withStaff = last(sp.staff) !== "0";
  const basis = last(sp.basis) === "catalog" ? "catalog" : "sales";
  const params = { basis, days: String(openDays), staff: withStaff ? "1" : "0" };

  const now = today();
  const thisMonth = monthOf(now);
  const isCurrent = month === thisMonth;
  const isFuture = month > thisMonth;
  const { from: monthStart, to: monthEnd } = monthRange(month);
  const histFrom = shiftMonth(month, -(HISTORY - 1));
  const histEnd = monthEnd < now ? monthEnd : now;

  const [charges, rows, sales, staffRows, daily, products, lang, t] = await Promise.all([
    getCharges(),
    getChargeMonths(shiftMonth(histFrom, -FALLBACK_MONTHS), month),
    getMonthlySales(histFrom, month),
    getStaffByMonth(histFrom, month),
    getDailyRevenue(monthRange(histFrom).from, histEnd),
    getMarginProducts(monthStart, monthEnd),
    getLang(),
    getT(),
  ]);

  /* ── the numbers ─────────────────────────────────────────────── */

  const catalog = products
    .filter((p) => p.active)
    .flatMap(itemsOf)
    .filter((i) => i.price > 0);
  const catalogRate = catalog.length ? catalog.reduce((s, i) => s + (i.price - i.cost) / i.price, 0) / catalog.length : null;

  const figuresOf = (m: string): MonthFigures => {
    const s = sales.find((r) => r.month === m);
    const staff = staffRows.find((r) => r.month === m);
    return monthFigures({
      month: m, charges, rows,
      staff: withStaff ? (staff?.amount ?? 0) : 0,
      revenue: s?.revenue ?? 0, cogs: s?.cogs ?? 0,
      catalogRate, useSales: basis === "sales",
    });
  };
  const daysOf = (m: string) => daily.filter((d) => d.date.startsWith(m));

  const f = figuresOf(month);
  const { revenue, fixed, breakEven, mcvRate } = f;
  const staffPaid = staffRows.find((r) => r.month === month)?.paid ?? 0;

  // The current month is still running: project it at its pace so far.
  const dim = Number(monthEnd.slice(8));
  const elapsed = isCurrent ? Number(now.slice(8)) : dim;
  const projection = isCurrent && revenue > 0 ? (revenue / elapsed) * dim : null;
  const reachedOn = breakEven != null && fixed > 0 ? crossingDay(daysOf(month), breakEven) : null;

  let pointMort: string;
  if (fixed === 0) pointMort = t.breakEven.noCharges;
  else if (breakEven == null) pointMort = t.breakEven.noMargin;
  else if (reachedOn) pointMort = fill(t.breakEven.pointMortOn, { date: dateLabel(reachedOn, lang) });
  else if (isFuture) pointMort = t.breakEven.pointMortFuture;
  else if (isCurrent) {
    const expected = revenue > 0 ? addDays(now, Math.ceil((breakEven - revenue) / (revenue / elapsed))) : null;
    pointMort =
      expected && expected <= monthEnd
        ? fill(t.breakEven.pointMortExpected, { date: dateLabel(expected, lang) })
        : fill(t.breakEven.pointMortLate, { amount: mad(breakEven - (projection ?? 0)) });
  } else pointMort = fill(t.breakEven.pointMortMissed, { amount: mad(breakEven - revenue) });

  const perDay = breakEven != null ? breakEven / openDays : null;
  const openLeft = Math.max(1, Math.round(((dim - elapsed + 1) * openDays) / dim));
  const monthLeft = breakEven != null ? breakEven - revenue : null;
  const projResult = projection != null && mcvRate != null ? projection * mcvRate - fixed : null;

  // The charges in force that month, line by line.
  const fixedLines = charges.filter((c) => c.kind === "fixed" && appliesIn(c, month));
  const monthlyLines = monthlyFor(charges, rows, month);
  const variableLines = charges.filter((c) => c.kind === "variable" && appliesIn(c, month));

  // Months before the first sale typed in (the shop not open yet, or not using the till): nothing to judge.
  const firstSalesMonth = sales.find((r) => r.revenue > 0)?.month;
  const history = Array.from({ length: HISTORY }, (_, i) => shiftMonth(histFrom, i)).map((m) => {
    const h = figuresOf(m);
    return { ...h, reached: h.breakEven != null && h.fixed > 0 ? crossingDay(daysOf(m), h.breakEven) : null };
  });

  const alone = (i: Item) => {
    const unit = i.price * (1 - f.variableRate) - i.cost;
    return unit > 0 && fixed > 0 ? fixed / unit : null;
  };
  const href = (m: string) => `/gestion/admin/break-even?${new URLSearchParams({ ...params, month: m })}`;

  return (
    <>
      <PageHeader title={t.nav.breakEven} sub={t.breakEven.sub}>
        <MonthNav month={month} path="/gestion/admin/break-even" params={params} />
      </PageHeader>

      <form method="get" className="g-panel mb-6 flex flex-wrap items-end gap-3">
        <input type="hidden" name="month" value={month} />
        <Field label={t.breakEven.basis}>
          <select name="basis" className="g-input" defaultValue={basis}>
            <option value="sales">{t.breakEven.basisSales}</option>
            <option value="catalog">{t.breakEven.basisCatalog}</option>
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
        <Link href="/gestion/admin/charges" className="g-btn g-btn-ghost ms-auto">
          {t.breakEven.addCharges}
        </Link>
      </form>

      {fixed === 0 && (
        <div className="g-panel mb-6 max-w-xl">
          <p className="text-sm">{t.breakEven.noCharges}</p>
          <Link href="/gestion/admin/charges" className="g-btn mt-3">
            {t.breakEven.addCharges}
          </Link>
        </div>
      )}
      {basis === "sales" && !f.fromSales && <p className="g-muted mb-4 text-sm">{t.breakEven.noSales}</p>}
      {f.monthlyEstimated && <p className="g-muted mb-4 text-sm">{t.breakEven.monthlyEstimated}</p>}
      {f.grossRate == null && <p className="mb-4 text-sm text-[var(--g-bad)]">{t.breakEven.noProducts}</p>}
      {mcvRate != null && mcvRate <= 0 && <p className="mb-4 text-sm text-[var(--g-bad)]">{t.breakEven.noMargin}</p>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={t.breakEven.kpiFixed}
          value={mad(fixed)}
          note={fill(t.breakEven.kpiFixedNote, { charges: mad(f.fixedCharges), monthly: mad(f.monthlyCharges), staff: mad(f.staff) })}
        />
        <Stat
          label={t.breakEven.kpiGross}
          value={pct(f.grossRate)}
          note={f.fromSales ? fill(t.breakEven.kpiGrossSales, { amount: mad(revenue) }) : fill(t.breakEven.kpiGrossCatalog, { n: catalog.length })}
        />
        <Stat label={t.breakEven.kpiVariable} value={pct(f.variableRate)} note={t.breakEven.kpiVariableNote} />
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
              revenue={projection ?? revenue}
              labels={{
                axis: t.breakEven.axis,
                revenue: t.bilan.lineRevenue,
                costs: t.breakEven.lineCosts,
                fixed: t.breakEven.fixedLine,
                breakEven: t.breakEven.markBreakEven,
                actual: projection != null ? t.breakEven.markProjection : t.breakEven.markActual,
                net: t.breakEven.net,
                cur: t.cur,
              }}
            />
          </div>
        </div>
      </Section>

      <Section title={monthLabel(month, lang)}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="g-card sm:col-span-2">
            <p className="mb-2 text-xl font-medium tabular-nums">{breakEven ? pct(revenue / breakEven) : "—"}</p>
            <Meter value={revenue} target={breakEven ?? 0} />
            <p className="g-muted mt-2 text-xs">{fill(t.breakEven.monthText, { done: mad(revenue), target: breakEven != null ? mad(breakEven) : "—" })}</p>
            {monthLeft != null && fixed > 0 && (monthLeft <= 0 || isCurrent) && (
              <p className="mt-2 text-sm">
                {monthLeft <= 0
                  ? fill(t.breakEven.monthReached, { pct: pct(mcvRate) })
                  : fill(t.breakEven.monthLeft, { amount: mad(monthLeft), perDay: mad(monthLeft / openLeft) })}
              </p>
            )}
          </div>
          <Stat
            label={t.breakEven.kpiSales}
            value={mad(revenue)}
            note={projection != null ? fill(t.breakEven.kpiProjection, { amount: mad(projection) }) : t.breakEven.kpiSalesNote}
          />
          <Stat
            label={t.breakEven.kpiGap}
            value={breakEven != null ? mad(revenue - breakEven) : "—"}
            tone={breakEven != null ? (revenue < breakEven ? "bad" : "good") : undefined}
            note={t.breakEven.kpiGapNote}
          />
          <Stat
            label={t.breakEven.kpiResultMonth}
            value={f.result != null ? mad(f.result) : "—"}
            tone={f.result != null ? (f.result < 0 ? "bad" : "good") : undefined}
            note={projResult != null ? fill(t.breakEven.kpiResultProj, { amount: mad(projResult) }) : t.breakEven.kpiResultDone}
          />
        </div>
      </Section>

      <Section
        title={fill(t.breakEven.chargesTitle, { month: monthLabel(month, lang) })}
        aside={
          <Link href={`/gestion/admin/charges?month=${month}`} className="text-sm underline underline-offset-4">
            {t.breakEven.chargesEdit}
          </Link>
        }
      >
        <p className="g-muted mb-3 text-sm">{t.breakEven.chargesSub}</p>
        <div className="g-table-wrap">
          <table className="g-table">
            <thead>
              <tr>
                <th>{t.breakEven.colCharge}</th>
                <th>{t.breakEven.colKind}</th>
                <th className="num">{t.breakEven.colMonthAmount}</th>
              </tr>
            </thead>
            <tbody>
              {fixedLines.map((c) => (
                <tr key={c.id}>
                  <td>
                    {c.name}
                    {c.period !== "month" && (
                      <span className="g-muted text-xs">
                        {" "}
                        · {mad(c.amount)} {t.charges.every[c.period]}
                      </span>
                    )}
                  </td>
                  <td>{t.breakEven.kinds.fixed}</td>
                  <td className="num">{mad(monthlyAmount(c))}</td>
                </tr>
              ))}
              {monthlyLines.map((m) => (
                <tr key={m.charge.id}>
                  <td>
                    {m.charge.name}
                    {m.estimated && <span className="g-badge g-badge-warn ms-2">{t.breakEven.estimated}</span>}
                  </td>
                  <td>{t.breakEven.kinds.monthly}</td>
                  <td className="num">{mad(m.amount)}</td>
                </tr>
              ))}
              {withStaff && (
                <tr>
                  <td>
                    {t.breakEven.staffLine}
                    {staffPaid > 0 && <div className="g-muted text-xs">{fill(t.breakEven.staffNote, { paid: mad(staffPaid) })}</div>}
                  </td>
                  <td>{t.breakEven.kinds.staff}</td>
                  <td className="num">{mad(f.staff)}</td>
                </tr>
              )}
              <tr className="font-semibold">
                <td>{t.breakEven.kpiFixed}</td>
                <td />
                <td className="num">{mad(fixed)}</td>
              </tr>
              {variableLines.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{t.breakEven.kinds.variable}</td>
                  <td className="num">
                    {mad(((c.rate ?? 0) / 100) * revenue)} <span className="g-muted text-xs">({pct((c.rate ?? 0) / 100)})</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title={t.breakEven.historyTitle}>
        <p className="g-muted mb-3 text-sm">{t.breakEven.historySub}</p>
        <div className="g-table-wrap">
          <table className="g-table">
            <thead>
              <tr>
                <th>{t.breakEven.colMonth}</th>
                <th className="num">{t.breakEven.colSales}</th>
                <th className="num">{t.breakEven.kpiMcv}</th>
                <th className="num">{t.breakEven.colFixedAll}</th>
                <th className="num">{t.breakEven.colBe}</th>
                <th className="num">{t.breakEven.colGap}</th>
                <th className="num">{t.breakEven.colResult}</th>
                <th>{t.breakEven.colReached}</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => {
                const future = h.month > thisMonth || !firstSalesMonth || h.month < firstSalesMonth;
                const gap = h.breakEven != null && !future ? h.revenue - h.breakEven : null;
                return (
                  <tr key={h.month} className={h.month === month ? "bg-[var(--g-warn-bg)] font-semibold" : future ? "g-muted" : undefined}>
                    <td className="whitespace-nowrap">
                      <Link href={href(h.month)} className="underline-offset-4 hover:underline" aria-current={h.month === month ? "page" : undefined}>
                        {monthLabel(h.month, lang)}
                      </Link>
                    </td>
                    <td className="num">{h.revenue ? mad(h.revenue) : "—"}</td>
                    <td className="num">{pct(h.mcvRate)}</td>
                    <td className="num">
                      {mad(h.fixed)}
                      {h.monthlyEstimated && <span className="g-muted"> *</span>}
                    </td>
                    <td className="num">{h.breakEven != null ? mad(h.breakEven) : "—"}</td>
                    <td className={`num ${gap != null && gap < 0 ? "g-neg" : ""}`}>{gap != null ? mad(gap) : "—"}</td>
                    <td className={`num ${h.result != null && h.result < 0 && !future ? "g-neg" : ""}`}>{h.result != null && !future ? mad(h.result) : "—"}</td>
                    <td className="whitespace-nowrap">
                      {h.reached ? (
                        <span className="g-badge g-badge-good">{fill(t.breakEven.reachedShort, { date: dayLabel(h.reached, lang) })}</span>
                      ) : future || !h.revenue || h.fixed === 0 ? (
                        "—"
                      ) : (
                        <span className="g-badge g-badge-bad">{t.breakEven.notReachedShort}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {history.some((h) => h.monthlyEstimated) && <p className="g-muted mt-2 text-xs">* {t.breakEven.monthlyEstimated}</p>}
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
                    const mcv = i.price * (1 - f.variableRate) - i.cost;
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
