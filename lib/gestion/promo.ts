/*
 * Promotion simulator: what a discount costs, and how much more must be sold
 * to pay for it. Pure helpers, shared by the simulation page and its test.
 *
 * Rates are fractions (0.15 = 15 %). `v` is the share of revenue taken by
 * variable charges (card fees, commissions…), so it shrinks with the discount.
 */

/** One article over the promo window: price and cost per unit, and the units it would sell without a promo. */
export type PromoLine = { price: number; cost: number; units: number };

/** What one unit leaves once its cost and variable charges are paid, at discount `d`. */
export const unitMargin = (l: Pick<PromoLine, "price" | "cost">, d: number, v: number) => l.price * (1 - d) * (1 - v) - l.cost;

/**
 * Extra volume (0.25 = +25 %) a discount needs to leave the same margin,
 * `extra` MAD of promo costs included. null when the discounted price no
 * longer covers the cost: no volume pays for it.
 */
export function upliftNeeded(lines: PromoLine[], d: number, v: number, extra = 0) {
  const before = lines.reduce((s, l) => s + l.units * unitMargin(l, 0, v), 0);
  const after = lines.reduce((s, l) => s + l.units * unitMargin(l, d, v), 0);
  if (after <= 0) return null;
  return Math.max(0, (before + extra) / after - 1);
}

/** The largest discount an extra volume `u` pays for (no promo costs), 0 when the article has no margin. */
export function maxDiscount(l: Pick<PromoLine, "price" | "cost">, u: number, v: number) {
  const before = unitMargin(l, 0, v);
  if (before <= 0 || l.price <= 0) return 0;
  return Math.max(0, 1 - (before / (1 + u) + l.cost) / (l.price * (1 - v)));
}

/** Revenue and margin of the window with discount `d` and extra volume `u` on every line, less `extra` promo costs. */
export function scenario(lines: PromoLine[], d: number, u: number, v: number, extra = 0) {
  let revenue = 0, margin = 0, givenAway = 0;
  for (const l of lines) {
    const n = l.units * (1 + u);
    revenue += n * l.price * (1 - d);
    margin += n * unitMargin(l, d, v);
    givenAway += n * l.price * d;
  }
  return { revenue, margin: margin - extra, givenAway };
}

/** Rounds a discount down to a step a customer reads easily (5 %). */
export const roundDiscount = (d: number) => Math.floor(d * 20 + 1e-9) / 20;
