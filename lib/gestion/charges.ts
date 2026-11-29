/*
 * The standing charges of the shop and the break-even worked out from them.
 * Pure helpers, shared by the pages and the server actions.
 */

import { shiftMonth } from "./format";

export const chargeKinds = ["fixed", "variable", "monthly"] as const;
export type ChargeKind = (typeof chargeKinds)[number];
export const chargePeriods = ["month", "quarter", "year"] as const;
export type ChargePeriod = (typeof chargePeriods)[number];

export type Charge = {
  id: number; name: string; kind: ChargeKind;
  /** Fixed charges: the amount paid each `period`. */
  amount: number | null; period: ChargePeriod;
  /** Variable charges: a percentage of revenue (2.5 = 2.5 %). */
  rate: number | null;
  /** Monthly charges: read each month's amount from the expenses of this category instead of typing it. */
  expense_category: string | null;
  /** The months the charge applies to (YYYY-MM), either end open when null. */
  start_month: string | null; end_month: string | null;
  notes: string | null; active: boolean;
};

const months: Record<ChargePeriod, number> = { month: 1, quarter: 3, year: 12 };

/** A fixed charge brought to one month: a yearly insurance of 1 200 is 100 a month. */
export const monthlyAmount = (c: Pick<Charge, "amount" | "period">) => (c.amount ?? 0) / months[c.period];

/** Whether a charge counts in a given month: switched on, and inside its months. */
export const appliesIn = (c: Charge, month: string) =>
  c.active && (!c.start_month || c.start_month <= month) && (!c.end_month || c.end_month >= month);

/** One month's amount of a monthly charge (typed in, or summed from its expense category). */
export type ChargeMonth = { charge_id: number; month: string; amount: number };

/** How many earlier months stand in for a monthly charge whose month has no amount yet. */
export const FALLBACK_MONTHS = 3;

/** Active fixed charges per month, and active variable charges as a share of revenue (0.05 = 5 %), in `month` (or today's set). */
export function chargeTotals(charges: Charge[], month?: string) {
  const live = charges.filter((c) => (month ? appliesIn(c, month) : c.active));
  return {
    fixed: live.filter((c) => c.kind === "fixed").reduce((s, c) => s + monthlyAmount(c), 0),
    variableRate: live.filter((c) => c.kind === "variable").reduce((s, c) => s + (c.rate ?? 0), 0) / 100,
  };
}

/**
 * Each active monthly charge at its average over the months that have an
 * amount, and their sum.
 */
export function monthlyAverages(charges: Charge[], rows: ChargeMonth[]) {
  const per = charges
    .filter((c) => c.active && c.kind === "monthly")
    .map((c) => {
      const mine = rows.filter((m) => m.charge_id === c.id);
      return { charge: c, months: mine.length, average: mine.length ? mine.reduce((s, m) => s + m.amount, 0) / mine.length : 0 };
    });
  return { per, total: per.reduce((s, p) => s + p.average, 0) };
}

/**
 * The monthly charges of one month: the amount of that month, or — when
 * none is in yet — the average of the FALLBACK_MONTHS before, marked as an
 * estimate. `rows` must reach back that far.
 */
export function monthlyFor(charges: Charge[], rows: ChargeMonth[], month: string) {
  const before = new Set(Array.from({ length: FALLBACK_MONTHS }, (_, i) => shiftMonth(month, -(i + 1))));
  return charges
    .filter((c) => c.kind === "monthly" && appliesIn(c, month))
    .map((c) => {
      const own = rows.find((r) => r.charge_id === c.id && r.month === month);
      if (own) return { charge: c, amount: own.amount, estimated: false };
      const prev = rows.filter((r) => r.charge_id === c.id && before.has(r.month));
      return { charge: c, amount: prev.length ? prev.reduce((s, r) => s + r.amount, 0) / prev.length : 0, estimated: true };
    });
}

/** What one month's sales and charges come to, and its break-even. */
export type MonthFigures = {
  month: string;
  revenue: number; cogs: number;
  /** Gross margin rate: from the month's sales, or the catalog when it has none. */
  grossRate: number | null; fromSales: boolean;
  variableRate: number; mcvRate: number | null;
  fixedCharges: number; monthlyCharges: number; monthlyEstimated: boolean; staff: number;
  fixed: number;
  breakEven: number | null;
  /** Sales less cost of goods, variable and fixed charges. */
  result: number | null;
};

export function monthFigures(o: {
  month: string; charges: Charge[]; rows: ChargeMonth[]; staff: number;
  revenue: number; cogs: number; catalogRate: number | null; useSales: boolean;
}): MonthFigures {
  const totals = chargeTotals(o.charges, o.month);
  const monthly = monthlyFor(o.charges, o.rows, o.month);
  const monthlyCharges = monthly.reduce((s, m) => s + m.amount, 0);
  const fixed = totals.fixed + monthlyCharges + o.staff;
  const fromSales = o.useSales && o.revenue > 0;
  const grossRate = fromSales ? (o.revenue - o.cogs) / o.revenue : o.catalogRate;
  const mcvRate = grossRate != null ? grossRate - totals.variableRate : null;
  return {
    month: o.month,
    revenue: o.revenue, cogs: o.cogs,
    grossRate, fromSales,
    variableRate: totals.variableRate, mcvRate,
    fixedCharges: totals.fixed, monthlyCharges, monthlyEstimated: monthly.some((m) => m.estimated && m.amount > 0), staff: o.staff,
    fixed,
    breakEven: mcvRate != null && mcvRate > 0 ? fixed / mcvRate : null,
    result: mcvRate != null ? o.revenue * mcvRate - fixed : null,
  };
}

/** The first day the running total of daily sales reaches `target`, or null. */
export function crossingDay(days: { date: string; revenue: number }[], target: number) {
  let sum = 0;
  for (const d of [...days].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    sum += d.revenue;
    if (sum >= target) return d.date;
  }
  return null;
}

