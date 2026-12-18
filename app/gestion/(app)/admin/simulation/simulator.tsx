"use client";

import { useState, type ReactNode } from "react";
import { addDays, daysBetween } from "@/lib/gestion/bilan";
import { dateLabel, mad, pct, qty } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import type { Occasion, OccasionKey } from "@/lib/gestion/occasions";
import { maxDiscount, roundDiscount, scenario, unitMargin, upliftNeeded, type PromoLine } from "@/lib/gestion/promo";
import { useLang, useT } from "../../../_components/i18n";
import { OccasionCalendar } from "./occasion-calendar";

/** An article with its average price and cost per unit, and how many units it sells a day without a promo. */
export type SimProduct = { id: number; name: string; unit: string; price: number; cost: number; perDay: number };

/** An occasion's next buying window, and last year's. */
type SimOccasion = Occasion & { lastFrom: string; lastTo: string };

/** The same date a year earlier (29 February falls back to the 28th). */
const yearBefore = (d: string) => `${Number(d.slice(0, 4)) - 1}-${d.slice(5) === "02-29" ? "02-28" : d.slice(5)}`;

const num = (s: string) => {
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const signed = (n: number) => `${n > 0 ? "+" : ""}${mad(n)}`;
const tone = (n: number) => (n > 0.005 ? "good" : n < -0.005 ? "bad" : undefined);

const UPLIFTS = [0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 1];
const GRID_DISCOUNTS = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4];
const GRID_UPLIFTS = [0, 0.1, 0.2, 0.3, 0.5, 0.75, 1];

export function Simulator({
  products,
  occasions,
  variableRate: v,
  daily,
  today,
  paceDays,
}: {
  products: SimProduct[];
  /** In date order, the first one open now or coming up soonest. */
  occasions: SimOccasion[];
  variableRate: number;
  daily: { date: string; revenue: number }[];
  today: string;
  paceDays: number;
}) {
  const t = useT();
  const lang = useLang();
  const s = t.sim;

  const [event, setEvent] = useState<OccasionKey | "custom">(occasions[0]?.key ?? "custom");
  const [range, setRange] = useState(() => ({ from: occasions[0]?.from ?? today, to: occasions[0]?.to ?? today }));
  const [discount, setDiscount] = useState("15");
  const [uplift, setUplift] = useState("20");
  const [extra, setExtra] = useState("");
  const [picked, setPicked] = useState(() => new Set(products.filter((p) => p.perDay > 0).map((p) => p.id)));

  const occasion = occasions.find((o) => o.key === event);
  const pickEvent = (e: OccasionKey | "custom") => {
    setEvent(e);
    const o = occasions.find((x) => x.key === e);
    if (o) setRange({ from: o.from, to: o.to });
  };
  const toggle = (id: number) =>
    setPicked((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  /* ── the numbers ─────────────────────────────────────────────── */

  const { from, to } = range;
  const days = from && to && to >= from ? daysBetween(from, to) : 0;
  const d = Math.min(num(discount), 95) / 100;
  const u = num(uplift) / 100;
  const cost = num(extra);

  const rows = products.map((p) => ({ ...p, units: p.perDay * days, on: picked.has(p.id) }));
  const lines: PromoLine[] = rows.filter((r) => r.on);
  const base = scenario(lines, 0, 0, v);
  const promo = scenario(lines, d, u, v, cost);
  const delta = promo.margin - base.margin;
  const need = upliftNeeded(lines, d, v, cost);
  const rateBefore = base.revenue ? base.margin / base.revenue : null;
  const rateAfter = promo.revenue ? (promo.margin + cost) / promo.revenue : null;
  const spent = promo.givenAway + cost;

  // The discount at which the articles no longer cover their cost.
  const priceSum = lines.reduce((a, l) => a + l.units * l.price, 0);
  const lossAt = priceSum ? Math.max(0, 1 - lines.reduce((a, l) => a + l.units * l.cost, 0) / (priceSum * (1 - v))) : null;

  // The largest discount (by 0.5 %) the expected uplift pays for, costs included, rounded down to 5 %.
  let payable = 0;
  for (let x = 0.005; x < 0.95; x += 0.005) {
    const n = upliftNeeded(lines, x, v, cost);
    if (n == null || n > u) break;
    payable = x;
  }
  const suggested = roundDiscount(payable);

  // Last year's same occasion (Islamic feasts move ~11 days a year), or same dates, against the weeks before it.
  const lyFrom = occasion ? occasion.lastFrom : from ? yearBefore(from) : "";
  const lyTo = occasion ? occasion.lastTo : to ? yearBefore(to) : "";
  const paceFrom = lyFrom ? addDays(lyFrom, -paceDays) : "";
  const sumOf = (a: string, b: string) => daily.reduce((x, r) => (r.date >= a && r.date <= b ? x + r.revenue : x), 0);
  const lyPerDay = lyFrom && lyTo >= lyFrom ? sumOf(lyFrom, lyTo) / daysBetween(lyFrom, lyTo) : 0;
  const normalPerDay = paceFrom ? sumOf(paceFrom, addDays(lyFrom, -1)) / paceDays : 0;
  // Only compare when the till was already in use most of those weeks.
  const known = daily.length > 0 && daily[0].date <= addDays(paceFrom || today, 7);
  const observed = known && lyPerDay > 0 && normalPerDay > 0 ? lyPerDay / normalPerDay - 1 : null;

  const upliftRows = [...new Set([...UPLIFTS, u])].sort((a, b) => a - b);
  const pctIn = (x: number) => String(Math.round(x * 1000) / 10);

  return (
    <>
      <OccasionCalendar occasions={occasions} today={today} selected={event} onSelect={pickEvent} />

      <div className="g-panel mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={s.event}>
          <select className="g-input" value={event} onChange={(e) => pickEvent(e.target.value as OccasionKey | "custom")}>
            {occasions.map((o) => (
              <option key={o.key} value={o.key}>
                {s.occasions[o.key].name}
              </option>
            ))}
            <option value="custom">{s.custom}</option>
          </select>
        </Field>
        <Field label={s.from}>
          <input
            className="g-input"
            type="date"
            value={from}
            onChange={(e) => {
              setEvent("custom");
              setRange({ from: e.target.value, to });
            }}
          />
        </Field>
        <Field label={s.to}>
          <input
            className="g-input"
            type="date"
            value={to}
            min={from}
            onChange={(e) => {
              setEvent("custom");
              setRange({ from, to: e.target.value });
            }}
          />
        </Field>
        <p className="g-muted self-end pb-2.5 text-sm">{fill(s.days, { n: days })}</p>

        <Slider label={s.discount} value={discount} onChange={setDiscount} max={60} />
        <Slider label={s.uplift} value={uplift} onChange={setUplift} max={200} />
        <Field label={s.extra}>
          <input className="g-input" inputMode="decimal" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="0.00" />
          <span className="g-muted mt-1 block text-xs">{s.extraNote}</span>
        </Field>
        <p className="g-muted self-end text-xs">{fill(s.variableNote, { pct: pct(v) })}</p>
      </div>

      {!lines.length || !days ? (
        <p className="g-empty">{s.noProducts}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={s.kpiBase} value={mad(base.margin)} note={fill(s.kpiBaseNote, { amount: mad(base.revenue), n: paceDays })} />
            <Stat label={s.kpiPromo} value={mad(promo.margin)} note={fill(s.kpiPromoNote, { amount: mad(promo.revenue) })} />
            <Stat label={s.kpiDelta} value={signed(delta)} tone={tone(delta)} note={s.kpiDeltaNote} />
            <Stat
              label={s.kpiNeed}
              value={need != null ? `+${pct(need)}` : "—"}
              tone={need == null || need > u ? "bad" : "good"}
              note={need != null ? fill(s.kpiNeedNote, { amount: mad(base.revenue * (1 + need) * (1 - d)) }) : s.kpiNeedNone}
            />
            <Stat label={s.kpiGiven} value={mad(promo.givenAway)} note={s.kpiGivenNote} />
            <Stat label={s.kpiRoi} value={spent ? pct(delta / spent) : "—"} tone={spent ? tone(delta) : undefined} note={s.kpiRoiNote} />
            <Stat label={s.kpiRate} value={pct(rateAfter)} note={fill(s.kpiRateNote, { before: pct(rateBefore), after: pct(rateAfter) })} />
            <Stat label={s.kpiMax} value={pct(lossAt)} note={s.kpiMaxNote} />
          </div>

          <div className="mt-6 grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="g-card">
              <p className="g-label">{s.suggestTitle}</p>
              <p className="mt-1 text-sm">
                {suggested > 0
                  ? fill(s.suggest, { uplift: pct(u), max: pct(payable), pick: pct(suggested) })
                  : fill(s.suggestNone, { uplift: pct(u) })}
              </p>
              {suggested > 0 && Math.abs(suggested - d) > 1e-9 && (
                <button type="button" className="g-btn g-btn-sm mt-3" onClick={() => setDiscount(pctIn(suggested))}>
                  {fill(s.apply, { pct: pct(suggested) })}
                </button>
              )}
            </div>
            <div className="g-card">
              <p className="g-label">{s.lastYearTitle}</p>
              <p className="mt-1 text-sm">
                {observed != null
                  ? fill(s.lastYear, {
                      from: dateLabel(lyFrom, lang),
                      to: dateLabel(lyTo, lang),
                      perDay: mad(lyPerDay),
                      normal: mad(normalPerDay),
                      n: paceDays,
                      uplift: `${observed >= 0 ? "+" : ""}${pct(observed)}`,
                    })
                  : s.lastYearNone}
              </p>
              {observed != null && observed > 0 && (
                <button type="button" className="g-btn g-btn-ghost g-btn-sm mt-3" onClick={() => setUplift(pctIn(observed))}>
                  {s.useLastYear}
                </button>
              )}
            </div>
          </div>

          <Block title={s.scenariosTitle} sub={fill(s.scenariosSub, { discount: pct(d) })}>
            <div className="g-table-wrap">
              <table className="g-table">
                <thead>
                  <tr>
                    <th>{s.colUplift}</th>
                    <th className="num">{s.colRevenue}</th>
                    <th className="num">{s.colMargin}</th>
                    <th className="num">{s.colDelta}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {upliftRows.map((x) => {
                    const r = scenario(lines, d, x, v, cost);
                    const gap = r.margin - base.margin;
                    return (
                      <tr key={x} className={x === u ? "bg-[var(--g-warn-bg)] font-semibold" : undefined}>
                        <td>+{pct(x)}</td>
                        <td className="num">{mad(r.revenue)}</td>
                        <td className="num">{mad(r.margin)}</td>
                        <td className={`num ${gap < -0.005 ? "g-neg" : ""}`}>{signed(gap)}</td>
                        <td>
                          <span className={`g-badge ${gap >= -0.005 ? "g-badge-good" : "g-badge-bad"}`}>{gap >= -0.005 ? s.win : s.lose}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Block>

          <Block title={s.gridTitle} sub={s.gridSub}>
            <div className="g-table-wrap">
              <table className="g-table">
                <thead>
                  <tr>
                    <th>{s.colDiscount}</th>
                    {GRID_UPLIFTS.map((x) => (
                      <th key={x} className="num">
                        +{pct(x)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {GRID_DISCOUNTS.map((g) => (
                    <tr key={g}>
                      <th scope="row">−{pct(g)}</th>
                      {GRID_UPLIFTS.map((x) => {
                        const gap = scenario(lines, g, x, v, cost).margin - base.margin;
                        return (
                          <td
                            key={x}
                            className="num"
                            style={{ color: gap < -0.005 ? "var(--g-neg)" : "var(--g-pos)" }}
                          >
                            {signed(gap)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Block>
        </>
      )}

      <Block title={s.productsTitle} sub={fill(s.productsSub, { n: paceDays })}>
        <div className="mb-2 flex gap-2">
          <button type="button" className="g-btn g-btn-ghost g-btn-sm" onClick={() => setPicked(new Set(products.map((p) => p.id)))}>
            {s.all}
          </button>
          <button type="button" className="g-btn g-btn-ghost g-btn-sm" onClick={() => setPicked(new Set())}>
            {s.none}
          </button>
        </div>
        <div className="g-table-wrap">
          <table className="g-table">
            <thead>
              <tr>
                <th>{s.colItem}</th>
                <th className="num">{s.colNormal}</th>
                <th className="num">{s.colPrice}</th>
                <th className="num">{s.colMarginBefore}</th>
                <th className="num">{s.colMarginAfter}</th>
                <th className="num">{s.colNeed}</th>
                <th className="num">{s.colUnits}</th>
                <th className="num">{fill(s.colMax, { uplift: pct(u) })}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const after = unitMargin(r, d, v);
                const n = upliftNeeded([{ ...r, units: 1 }], d, v);
                const sold = r.units > 0;
                return (
                  <tr key={r.id} className={r.on ? undefined : "g-muted"}>
                    <td className="min-w-48">
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={r.on} onChange={() => toggle(r.id)} className="size-4 accent-[var(--color-accent)]" />
                        {r.name}
                      </label>
                      {!sold && <div className="g-muted ps-6 text-xs">{fill(s.noSales, { n: paceDays })}</div>}
                    </td>
                    <td className="num whitespace-nowrap">{sold ? `${qty(Math.round(r.units * 10) / 10)} ${r.unit}` : "—"}</td>
                    <td className="num">{mad(r.price)}</td>
                    <td className="num">{mad(unitMargin(r, 0, v))}</td>
                    <td className={`num ${after < 0 ? "g-neg" : ""}`}>{mad(after)}</td>
                    <td className={`num ${n == null ? "g-neg" : ""}`}>{n != null ? `+${pct(n)}` : s.never}</td>
                    <td className="num whitespace-nowrap">
                      {sold && n != null ? (
                        <>
                          {qty(Math.ceil(r.units * (1 + n)))} {r.unit}
                          <span className="g-muted text-xs"> (+{qty(Math.ceil(r.units * n))})</span>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="num">{pct(roundDiscount(maxDiscount(r, u, v)))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Block>

      <p className="g-muted mt-8 max-w-3xl text-xs">{s.method}</p>
    </>
  );
}

/* The server ui.tsx reads cookies, so the client page keeps its own copies of these three. */

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="g-label">{label}</span>
      {children}
    </label>
  );
}

function Slider({ label, value, onChange, max }: { label: string; value: string; onChange: (v: string) => void; max: number }) {
  return (
    <Field label={label}>
      <div className="flex items-center gap-2">
        <input
          type="range"
          min={0}
          max={max}
          step={1}
          value={Math.min(num(value), max)}
          onChange={(e) => onChange(e.target.value)}
          className="min-w-0 flex-1 accent-[var(--color-accent)]"
          aria-label={label}
        />
        <input className="g-input w-20" inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} />
        <span>%</span>
      </div>
    </Field>
  );
}

function Stat({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: "bad" | "good" }) {
  return (
    <div className="g-card g-stat" data-tone={tone}>
      <p className="g-label">{label}</p>
      <p className={`text-xl font-semibold tracking-tight tabular-nums sm:text-2xl ${tone === "bad" ? "text-[var(--g-bad)]" : tone === "good" ? "text-[var(--g-good)]" : ""}`}>
        <bdi dir="ltr">{value}</bdi>
      </p>
      {note && <p className="g-muted mt-0.5 text-xs">{note}</p>}
    </div>
  );
}

function Block({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="mb-1 text-base sm:text-lg">{title}</h2>
      <p className="g-muted mb-3 max-w-3xl text-sm">{sub}</p>
      {children}
    </section>
  );
}
