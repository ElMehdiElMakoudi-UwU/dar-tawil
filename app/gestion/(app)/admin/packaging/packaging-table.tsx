"use client";

import { useActionState, useEffect, useState, type ReactNode } from "react";
import { fill } from "@/lib/gestion/i18n";
import { mad, pct, qty } from "@/lib/gestion/format";
import { openingCost, packagingFigures, type PackagingMonthRow } from "@/lib/gestion/packaging";
import { savePackagingCounts } from "../../../actions";
import { Message, Submit, useSubmit } from "../../../_components/forms";
import { useT } from "../../../_components/i18n";
import { Icon } from "../../../_components/icons";

type Counts = Record<number, { opening: string; closing: string }>;

const toStr = (n: number | null) => (n == null ? "" : String(n));
/** null for an empty or unreadable box, so a missing count never reads as 0. */
const parse = (s: string) => {
  const v = s.trim().replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const initial = (rows: PackagingMonthRow[]): Counts =>
  Object.fromEntries(rows.map((r) => [r.id, { opening: toStr(r.opening_qty), closing: toStr(r.closing_qty) }]));

/**
 * One row per packaging item: the owner types the opening and closing
 * counts, deliveries come from the month's receipts, and the consumption and
 * its value are worked out as he types. Saved together as one `counts` field.
 */
export function PackagingTable({
  month,
  rows,
  revenue,
  receipts,
}: {
  month: string;
  rows: PackagingMonthRow[];
  /** Revenue of the sales typed in this month, for the packaging share. */
  revenue: number;
  receipts: number;
}) {
  const t = useT();
  const [state, run, pending] = useActionState(savePackagingCounts, undefined);
  const onSubmit = useSubmit(run);
  const [counts, setCounts] = useState<Counts>(() => initial(rows));
  const [saved, setSaved] = useState<Counts>(counts);

  useEffect(() => {
    if (state?.ok) setSaved(counts);
    // Only when a save comes back, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const dirty = rows.some((r) => counts[r.id].opening !== saved[r.id].opening || counts[r.id].closing !== saved[r.id].closing);
  const set = (id: number, key: "opening" | "closing", value: string) => setCounts((c) => ({ ...c, [id]: { ...c[id], [key]: value } }));
  const canFill = rows.some((r) => r.prev_closing != null && !counts[r.id].opening.trim());
  const fillFromPrev = () =>
    setCounts((c) => {
      const next = { ...c };
      for (const r of rows) if (r.prev_closing != null && !c[r.id].opening.trim()) next[r.id] = { ...c[r.id], opening: String(r.prev_closing) };
      return next;
    });

  const lines = rows.map((r) => {
    const opening = parse(counts[r.id].opening);
    const closing = parse(counts[r.id].closing);
    return { r, ...packagingFigures(r, opening, closing) };
  });
  const sum = (pick: (l: (typeof lines)[number]) => number | null) => lines.reduce((s, l) => s + (pick(l) ?? 0), 0);
  const totals = {
    opening: sum((l) => l.openingValue),
    received: rows.reduce((s, r) => s + r.received_value, 0),
    closing: sum((l) => l.closingValue),
    used: sum((l) => l.usedValue),
  };
  const done = lines.filter((l) => l.used != null).length;

  const payload = JSON.stringify(rows.map((r) => ({ itemId: r.id, opening: parse(counts[r.id].opening), closing: parse(counts[r.id].closing) })));

  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="month" value={month} />
      <input type="hidden" name="counts" value={payload} />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label={t.packaging.kpiOpening} value={mad(totals.opening)} />
        <Kpi label={t.packaging.kpiReceived} value={mad(totals.received)} note={fill(t.packaging.kpiReceivedNote, { n: receipts })} />
        <Kpi label={t.packaging.kpiClosing} value={mad(totals.closing)} note={t.packaging.kpiClosingNote} />
        <Kpi
          label={t.packaging.kpiUsed}
          value={mad(totals.used)}
          strong
          note={
            <>
              {revenue > 0 ? fill(t.packaging.kpiUsedNote, { pct: pct(totals.used / revenue), revenue: mad(revenue) }) : t.packaging.kpiUsedNoSales}
              <span className="block">{fill(t.packaging.counted, { n: done, total: rows.length })}</span>
            </>
          }
        />
      </div>

      {canFill && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <button type="button" className="g-btn g-btn-ghost g-btn-sm" onClick={fillFromPrev}>
            {t.packaging.usePrev}
          </button>
          <span className="g-muted text-xs">{t.packaging.usePrevNote}</span>
        </div>
      )}

      <div className="g-table-wrap">
        <table className="g-table">
          <thead>
            <tr>
              <th>{t.packaging.item}</th>
              <th className="num">{t.packaging.opening}</th>
              <th className="num">{t.packaging.received}</th>
              <th className="num">{t.packaging.closing}</th>
              <th className="num">{t.packaging.used}</th>
              <th className="num">{t.packaging.avgCost}</th>
              <th className="num">{t.packaging.usedValue}</th>
              <th className="num">{t.packaging.closingValue}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map(({ r, used, avg, usedValue, closingValue }) => (
              <tr key={r.id}>
                <td>
                  {r.name}
                  <div className="g-muted text-xs">
                    {r.unit} · {fill(t.packaging.openingCostHint, { cost: mad(openingCost(r)) })}
                  </div>
                </td>
                <td className="num">
                  <input
                    inputMode="decimal"
                    className="g-input w-24 text-end tabular-nums"
                    value={counts[r.id].opening}
                    onChange={(e) => set(r.id, "opening", e.target.value)}
                    placeholder={r.prev_closing != null ? String(r.prev_closing) : ""}
                    aria-label={`${t.packaging.opening} — ${r.name}`}
                  />
                  {r.prev_closing != null && !counts[r.id].opening.trim() && (
                    <div className="g-muted mt-0.5 text-xs">{fill(t.packaging.prevHint, { qty: qty(r.prev_closing) })}</div>
                  )}
                </td>
                <td className="num tabular-nums">{r.received_qty ? `+${qty(r.received_qty)}` : "—"}</td>
                <td className="num">
                  <input
                    inputMode="decimal"
                    className="g-input w-24 text-end tabular-nums"
                    value={counts[r.id].closing}
                    onChange={(e) => set(r.id, "closing", e.target.value)}
                    aria-label={`${t.packaging.closing} — ${r.name}`}
                  />
                </td>
                <td className={`num tabular-nums ${used != null && used < 0 ? "g-neg" : ""}`} title={used != null && used < 0 ? t.packaging.negative : undefined}>
                  {qty(used)}
                </td>
                <td className="num tabular-nums">{mad(avg)}</td>
                <td className={`num font-medium tabular-nums ${usedValue != null && usedValue < 0 ? "g-neg" : ""}`}>{mad(usedValue)}</td>
                <td className="num tabular-nums">{mad(closingValue)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={6}>{t.common.total}</td>
              <td className="num">{mad(totals.used)}</td>
              <td className="num">{mad(totals.closing)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {lines.some((l) => l.used != null && l.used < 0) && <p className="mt-3 text-sm text-[var(--g-bad)]">{t.packaging.negative}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Submit pending={pending}>{t.packaging.save}</Submit>
        {dirty && <span className="g-muted text-sm">{t.packaging.unsaved}</span>}
      </div>
      <Message state={state} />
      <p className="g-muted mt-4 max-w-3xl text-xs">{t.packaging.note}</p>
    </form>
  );
}

function Kpi({ label, value, note, strong }: { label: string; value: string; note?: React.ReactNode; strong?: boolean }) {
  return (
    <div className="g-card">
      <p className="g-label">{label}</p>
      <p className={`text-xl tabular-nums sm:text-2xl ${strong ? "font-semibold" : "font-medium"}`}>
        <bdi dir="ltr">{value}</bdi>
      </p>
      {note && <p className="g-muted mt-0.5 text-xs">{note}</p>}
    </div>
  );
}

/** One day's deliveries: a summary row that unfolds into its detail rows. */
export function ReceiptDay({ label, lines, total, children }: { label: string; lines: number; total: number; children: ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <tbody>
      <tr className="cursor-pointer" onClick={() => setOpen(!open)}>
        <td className="whitespace-nowrap font-medium">
          <button type="button" className="inline-flex items-center gap-1.5" aria-expanded={open}>
            <Icon name="chevron" className={`size-4 opacity-60 transition-transform ${open ? "rotate-180" : ""}`} />
            {label}
          </button>
        </td>
        <td className="g-muted" colSpan={3}>
          {fill(t.packaging.receiptLines, { n: lines })}
        </td>
        <td className="num tabular-nums font-medium">{mad(total)}</td>
        <td colSpan={3} />
      </tr>
      {open && children}
    </tbody>
  );
}
