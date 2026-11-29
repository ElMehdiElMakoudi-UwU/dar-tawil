/*
 * The standing charges of the shop and the break-even worked out from them.
 * Pure helpers, shared by the pages and the server actions.
 */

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
  notes: string | null; active: boolean;
};

const months: Record<ChargePeriod, number> = { month: 1, quarter: 3, year: 12 };

/** A fixed charge brought to one month: a yearly insurance of 1 200 is 100 a month. */
export const monthlyAmount = (c: Pick<Charge, "amount" | "period">) => (c.amount ?? 0) / months[c.period];

/** Active fixed charges per month, and active variable charges as a share of revenue (0.05 = 5 %). */
export function chargeTotals(charges: Charge[]) {
  const active = charges.filter((c) => c.active);
  return {
    fixed: active.filter((c) => c.kind === "fixed").reduce((s, c) => s + monthlyAmount(c), 0),
    variableRate: active.filter((c) => c.kind === "variable").reduce((s, c) => s + (c.rate ?? 0), 0) / 100,
  };
}

/** One month's amount of a monthly charge (typed in, or summed from its expense category). */
export type ChargeMonth = { charge_id: number; month: string; amount: number };

/**
 * Each active monthly charge at its average over the months that have an
 * amount, and their sum: what the break-even counts as a fixed charge.
 */
export function monthlyAverages(charges: Charge[], months: ChargeMonth[]) {
  const per = charges
    .filter((c) => c.active && c.kind === "monthly")
    .map((c) => {
      const rows = months.filter((m) => m.charge_id === c.id);
      return { charge: c, months: rows.length, average: rows.length ? rows.reduce((s, m) => s + m.amount, 0) / rows.length : 0 };
    });
  return { per, total: per.reduce((s, p) => s + p.average, 0) };
}

/** Average length of a month, to bring any number of days of sales to a month. */
export const MONTH_DAYS = 365.25 / 12;
