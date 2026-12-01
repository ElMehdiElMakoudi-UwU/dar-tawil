/**
 * Quantity offers on a pack, such as tablettes: 2 for 250 MAD, 4 for 480 MAD.
 * Stored on catalog_packs.deals (db/migrations/019_catalog_deals.sql) and
 * counted over every flavour of the pack together.
 */
export type Deal = { qty: number; price: number };

/**
 * The cheapest way to pay for `n` pieces at `unit` each, using the offers
 * as often as they help: with 2 → 250 and 4 → 480 at 130, three pieces are
 * 250 + 130 and six are 480 + 250.
 */
export function dealTotal(n: number, unit: number, deals: readonly Deal[]) {
  const best = [0];
  for (let i = 1; i <= n; i++) {
    let cost = best[i - 1] + unit;
    for (const d of deals) if (d.qty <= i) cost = Math.min(cost, best[i - d.qty] + d.price);
    best.push(cost);
  }
  return best[n];
}

/** "2=250, 4=480" → [{ qty: 2, price: 250 }, { qty: 4, price: 480 }]; null when malformed. */
export function parseDeals(input: string): Deal[] | null {
  const parts = input.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  const deals: Deal[] = [];
  for (const part of parts) {
    const m = part.match(/^(\d+)\s*[=:x×]\s*(\d+(?:[.,]\d+)?)$/i);
    if (!m) return null;
    const qty = Number(m[1]);
    const price = Number(m[2].replace(",", "."));
    if (qty < 2 || !(price >= 0)) return null;
    deals.push({ qty, price });
  }
  return deals.sort((a, b) => a.qty - b.qty);
}

export const formatDeals = (deals: readonly Deal[]) => deals.map((d) => `${d.qty}=${d.price}`).join(", ");

/** Reads the column as stored, ignoring anything that is not a list of offers. */
export function readDeals(value: unknown): Deal[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((d): d is Deal => Number.isInteger(d?.qty) && d.qty >= 2 && typeof d?.price === "number" && d.price >= 0)
    .sort((a, b) => a.qty - b.qty);
}
