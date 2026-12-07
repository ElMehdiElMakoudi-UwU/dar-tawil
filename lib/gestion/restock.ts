/** Reorder maths, kept pure so it can be tested without a database. */

export type RestockInput = { in_stock: number; sold: number; reorder_level: number };

/**
 * From what sold over the last `days` days: the daily rate, how many days
 * the stock lasts at that rate (null if nothing sold), and how much to buy
 * to cover `cover` days and still sit at the reorder level, in whole stock units.
 */
export function restock({ in_stock, sold, reorder_level }: RestockInput, days: number, cover: number) {
  const rate = Math.max(sold, 0) / days;
  const daysLeft = rate > 0 ? Math.max(in_stock, 0) / rate : null;
  const need = rate * cover + reorder_level - in_stock;
  return { rate, daysLeft, suggest: need > 0.0005 ? Math.ceil(need - 0.0005) : 0 };
}
