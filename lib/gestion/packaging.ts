/*
 * Packaging (bags, boxes, ribbons…) follows a monthly inventory:
 *   used = opening stock + deliveries − closing stock,
 * valued at the month's weighted average unit cost (CMUP):
 *   (opening qty × opening cost + deliveries at their cost) ÷ (opening qty + delivered qty).
 * What was used is a charge of the month; what is left is stock at that cost.
 * Pure helpers, shared by the pages, the client table and the server actions.
 */

import { daysBetween } from "./bilan";
import { monthRange } from "./format";

export type PackagingItem = {
  id: number; name: string; unit: string; unit_cost: number; active: boolean; notes: string | null;
};

/** One item over one month, as stored. */
export type PackagingMonthRow = {
  id: number; name: string; unit: string; unit_cost: number; active: boolean;
  opening_qty: number | null; opening_cost: number | null; closing_qty: number | null;
  /** Deliveries dated inside the month. */
  received_qty: number; received_value: number;
  /** The previous month's closing count and its average cost, to start from. */
  prev_closing: number | null; prev_avg: number | null;
};

/** The cost given to the opening stock: as saved, else the previous month's average, else the item's cost. */
export const openingCost = (r: Pick<PackagingMonthRow, "opening_cost" | "prev_avg" | "unit_cost">) =>
  r.opening_cost ?? r.prev_avg ?? r.unit_cost;

/** Weighted average unit cost over the month; the fallback when nothing was in stock or delivered. */
export function averageCost(openingQty: number | null, openingUnitCost: number, receivedQty: number, receivedValue: number, fallback: number) {
  const q = (openingQty ?? 0) + receivedQty;
  return q > 0 ? ((openingQty ?? 0) * openingUnitCost + receivedValue) / q : fallback;
}

export type PackagingFigures = {
  avg: number;
  openingValue: number | null;
  closingValue: number | null;
  /** null until both counts are in. */
  used: number | null;
  usedValue: number | null;
};

export function packagingFigures(
  r: Pick<PackagingMonthRow, "unit_cost" | "received_qty" | "received_value" | "opening_cost" | "prev_avg">,
  opening: number | null,
  closing: number | null,
): PackagingFigures {
  const oc = openingCost(r);
  const avg = averageCost(opening, oc, r.received_qty, r.received_value, r.unit_cost);
  const used = opening != null && closing != null ? opening + r.received_qty - closing : null;
  return {
    avg,
    openingValue: opening == null ? null : opening * oc,
    closingValue: closing == null ? null : closing * avg,
    used,
    usedValue: used == null ? null : used * avg,
  };
}

/** A month's packaging charge: the value used by the items counted at both ends. */
export type PackagingMonth = { month: string; used: number; closing: number; items: number };

/**
 * The packaging charge of any date range, from the monthly inventories: each
 * month is spread evenly over its days, so a range covering 10 days of a
 * 30-day month takes a third of it. Months without both counts bring nothing.
 */
export function packagingBetween(months: PackagingMonth[], from: string, to: string) {
  let amount = 0;
  let covered = 0;
  for (const m of months) {
    const r = monthRange(m.month.slice(0, 7));
    const start = r.from > from ? r.from : from;
    const end = r.to < to ? r.to : to;
    if (end < start) continue;
    const n = daysBetween(start, end);
    amount += (m.used * n) / daysBetween(r.from, r.to);
    covered += n;
  }
  return { amount, covered, days: daysBetween(from, to) };
}

