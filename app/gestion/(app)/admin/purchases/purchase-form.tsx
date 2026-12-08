"use client";

import { useActionState, useEffect, useState } from "react";
import { mad } from "@/lib/gestion/format";
import { savePurchase } from "../../../actions";
import { Message, Submit, useSubmit } from "../../../_components/forms";
import { useT } from "../../../_components/i18n";

export type Product = { id: number; sku: string; name: string; unit: string; unit_cost: number };
type Saved = {
  id: number; date: string; supplier: string | null; ref: string | null; paid: boolean; notes: string | null;
  lines: { productId: number; qty: number; unitCost: number }[];
};
type Line = { qty: string; unitCost: string };

const num = (s: string) => Number(s.replace(",", ".")) || 0;
const lineTotal = (l: Line) => num(l.qty) * num(l.unitCost);

/**
 * One supplier delivery: the header once, then one row per product where
 * the quantity is typed; the cost starts at the product's current cost
 * (editable). Rows with a quantity are sent as one `lines` JSON field.
 */
export function PurchaseForm({
  products,
  suppliers,
  today,
  purchase,
  initial,
}: {
  products: Product[];
  suppliers: string[];
  today: string;
  purchase?: Saved;
  /** A new purchase's lines to start from (the restock page's suggestion), at each product's current cost. */
  initial?: { productId: number; qty: number }[];
}) {
  const t = useT();
  const [state, run, pending] = useActionState(savePurchase, undefined);
  const onSubmit = useSubmit(run);
  const blank = (): Record<number, Line> => Object.fromEntries(products.map((p) => [p.id, { qty: "", unitCost: String(p.unit_cost) }]));
  const [lines, setLines] = useState<Record<number, Line>>(() => {
    const ls = blank();
    for (const l of purchase?.lines ?? []) ls[l.productId] = { qty: String(l.qty), unitCost: String(l.unitCost) };
    for (const l of purchase ? [] : (initial ?? [])) if (ls[l.productId]) ls[l.productId].qty = String(l.qty);
    return ls;
  });
  const [formKey, setFormKey] = useState(0);

  useEffect(() => {
    if (state?.ok && !purchase) {
      setLines(blank());
      setFormKey((k) => k + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, purchase]);

  const update = (id: number, patch: Partial<Line>) => setLines((ls) => ({ ...ls, [id]: { ...ls[id], ...patch } }));
  const filled = products.filter((p) => num(lines[p.id].qty) !== 0);
  const payload = JSON.stringify(filled.map((p) => ({ productId: p.id, qty: num(lines[p.id].qty), unitCost: num(lines[p.id].unitCost) })));
  const total = filled.reduce((s, p) => s + lineTotal(lines[p.id]), 0);

  return (
    <form onSubmit={onSubmit} key={formKey} className="space-y-4">
      {purchase && <input type="hidden" name="id" value={purchase.id} />}
      <input type="hidden" name="lines" value={payload} />

      <div className="g-card grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block">
          <span className="g-label">{t.common.date}</span>
          <input className="g-input" type="date" name="date" defaultValue={purchase?.date ?? today} required />
        </label>
        <label className="block">
          <span className="g-label">{t.purchases.supplier}</span>
          <input className="g-input" name="supplier" list="suppliers" autoComplete="off" defaultValue={purchase?.supplier ?? ""} />
          <datalist id="suppliers">
            {suppliers.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        <label className="block">
          <span className="g-label">{t.purchases.ref}</span>
          <input className="g-input" name="ref" autoComplete="off" defaultValue={purchase?.ref ?? ""} />
        </label>
        <label className="block">
          <span className="g-label">{t.common.notes}</span>
          <input className="g-input" name="notes" defaultValue={purchase?.notes ?? ""} />
        </label>
      </div>

      <div className="g-table-wrap">
        <table className="g-table">
          <thead>
            <tr>
              <th>{t.common.product}</th>
              <th className="num">{t.common.quantity}</th>
              <th className="num">{t.common.unitCostMad}</th>
              <th className="num">{t.common.total}</th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => {
              const l = lines[p.id];
              return (
                <tr key={p.id}>
                  <td>
                    {p.name} <span className="g-muted text-xs">{p.sku}{p.unit !== "U" ? ` · ${p.unit}` : ""}</span>
                  </td>
                  <td className="num">
                    <input
                      className="g-input w-24 text-end tabular-nums"
                      inputMode="decimal"
                      value={l.qty}
                      onChange={(e) => update(p.id, { qty: e.target.value })}
                      aria-label={`${t.common.quantity} — ${p.name}`}
                    />
                  </td>
                  <td className="num">
                    <input
                      className="g-input w-24 text-end tabular-nums"
                      inputMode="decimal"
                      value={l.unitCost}
                      onChange={(e) => update(p.id, { unitCost: e.target.value })}
                      aria-label={`${t.common.unitCostMad} — ${p.name}`}
                    />
                  </td>
                  <td className="num tabular-nums">{num(l.qty) ? mad(lineTotal(l)) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="g-panel flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="paid" defaultChecked={purchase?.paid ?? true} className="size-4 accent-[var(--color-accent)]" />
            {t.common.paid}
          </label>
          <label className="flex items-center gap-2">
            {/* On by default for a new delivery only: an old one shouldn't roll costs back. */}
            <input type="checkbox" name="update_cost" defaultChecked={!purchase} className="size-4 accent-[var(--color-accent)]" />
            {t.purchases.updateCost}
          </label>
        </div>
        <div className="flex items-center gap-4">
          <p className="text-lg">
            {t.common.total} <span className="font-medium tabular-nums">{mad(total)}</span> {t.cur}
          </p>
          <Submit pending={pending}>{t.purchases.save}</Submit>
        </div>
      </div>
      <Message state={state} />
    </form>
  );
}
