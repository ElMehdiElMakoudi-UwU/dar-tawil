"use client";

import { useState } from "react";
import { mad, pct as fmtPct } from "@/lib/gestion/format";

type Row = { id: number; sku: string; name: string; unit: string; price: number; unit_cost: number; pct: number };

const num = (s: string) => Number(s.replace(",", ".")) || 0;
const round2 = (n: number) => String(Math.round(n * 100) / 100);

/** One row per product; the % field is what gets saved, the MAD field just converts to it. */
export function DiscountRows({ rows }: { rows: Row[] }) {
  return rows.map((r) => <DiscountRow key={r.id} r={r} />);
}

function DiscountRow({ r }: { r: Row }) {
  const [pct, setPct] = useState(r.pct ? String(r.pct) : "");
  const [amount, setAmount] = useState(r.pct ? round2((r.price * r.pct) / 100) : "");
  const margin = r.price - r.unit_cost;
  const net = r.price * (1 - num(pct) / 100);
  const after = net - r.unit_cost;

  return (
    <tr>
      <td>
        {r.name}
        <div className="g-muted text-xs">
          {r.sku} · {r.unit}
        </div>
      </td>
      <td className="num">{mad(r.price)}</td>
      <td className="num">{mad(r.unit_cost)}</td>
      <td className={`num ${margin < 0 ? "g-neg" : ""}`}>{mad(margin)}</td>
      <td className="num">{r.price ? fmtPct(margin / r.price) : "—"}</td>
      <td className="num">
        <input
          className="g-input w-20 text-end tabular-nums"
          name={`d_${r.id}`}
          inputMode="decimal"
          aria-label={`% — ${r.name}`}
          value={pct}
          onChange={(e) => {
            setPct(e.target.value);
            setAmount(e.target.value ? round2((r.price * num(e.target.value)) / 100) : "");
          }}
        />
      </td>
      <td className="num">
        <input
          className="g-input w-24 text-end tabular-nums"
          inputMode="decimal"
          aria-label={`MAD — ${r.name}`}
          value={amount}
          disabled={!r.price}
          onChange={(e) => {
            setAmount(e.target.value);
            setPct(e.target.value && r.price ? round2((num(e.target.value) / r.price) * 100) : "");
          }}
        />
      </td>
      <td className={`num ${num(pct) && after < 0 ? "g-neg" : ""}`}>
        {num(pct) ? (
          <>
            {mad(after)}
            <div className="g-muted text-xs">{net ? fmtPct(after / net) : "—"}</div>
          </>
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}
