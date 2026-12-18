"use client";

import { daysBetween } from "@/lib/gestion/bilan";
import { dateLabel, dayLabel, monthLabel, monthOf, monthRange, shiftMonth } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { isHijri, type Occasion, type OccasionKey } from "@/lib/gestion/occasions";
import { useLang, useT } from "../../../_components/i18n";

/**
 * The twelve months ahead with every gifting occasion: its day in full
 * colour, its buying window tinted. Clicking one picks it for the simulator,
 * and its preparation tip shows above.
 */
export function OccasionCalendar({
  occasions,
  today,
  selected,
  onSelect,
}: {
  occasions: Occasion[];
  today: string;
  selected: OccasionKey | "custom";
  onSelect: (key: OccasionKey) => void;
}) {
  const t = useT();
  const lang = useLang();
  const s = t.sim;
  const current = occasions.find((o) => o.key === selected);

  // Which occasion a day belongs to: its own day first, then the picked one's window, then any window.
  const at = (date: string) => {
    const open = occasions.filter((o) => o.from <= date && date <= o.to);
    return open.find((o) => o.day === date) ?? open.find((o) => o.key === selected) ?? open[0];
  };

  const status = (o: Occasion) => {
    if (o.day === today) return s.isToday;
    if (o.from <= today) return s.ongoing;
    return fill(s.inDays, { n: daysBetween(today, o.from) - 1 });
  };

  // One letter a day (L M M J… / ن ث ر خ…), Monday first: 2024-01-01 was a Monday.
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Date(Date.UTC(2024, 0, 1 + i)).toLocaleDateString(lang === "ar" ? "ar-MA" : "fr-FR", { weekday: "narrow", timeZone: "UTC" }),
  );
  const months = Array.from({ length: 12 }, (_, i) => shiftMonth(monthOf(today), i));

  return (
    <section className="mb-8">
      <h2 className="mb-1 text-base sm:text-lg">{s.calendarTitle}</h2>
      <p className="g-muted mb-3 max-w-3xl text-sm">{s.calendarSub}</p>

      <div className="mb-3 flex flex-wrap gap-2">
        {occasions.map((o) => (
          <button
            key={o.key}
            type="button"
            onClick={() => onSelect(o.key)}
            aria-pressed={o.key === selected}
            className={`g-btn g-btn-sm ${o.key === selected ? "" : "g-btn-ghost"}`}
          >
            {s.occasions[o.key].name} · {dayLabel(o.day, lang)}
          </button>
        ))}
      </div>

      {current && (
        <div className="g-card mb-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-lg font-semibold">
              {s.occasions[current.key].name} — {dateLabel(current.day, lang)}
            </p>
            <span className="g-badge g-badge-warn">{status(current)}</span>
          </div>
          <p className="g-muted mt-1 text-sm">{fill(s.windowText, { from: dateLabel(current.from, lang), to: dateLabel(current.to, lang) })}</p>
          <p className="mt-3 text-sm">
            <span className="g-label me-1 inline">{s.prepare}</span>
            {s.occasions[current.key].tip}
          </p>
          {isHijri(current.key) && <p className="g-muted mt-2 text-xs">{s.hijriNote}</p>}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {months.map((m) => {
          const { to } = monthRange(m);
          const days = Number(to.slice(8));
          // Monday-first offset of the 1st.
          const lead = (new Date(`${m}-01T00:00:00Z`).getUTCDay() + 6) % 7;
          return (
            <div key={m} className="g-card p-3">
              <p className="mb-2 text-sm font-medium">{monthLabel(m, lang)}</p>
              <div className="grid grid-cols-7 gap-0.5 text-center text-xs">
                {weekdays.map((w, i) => (
                  <span key={i} className="g-muted pb-1">
                    {w}
                  </span>
                ))}
                {Array.from({ length: lead }, (_, i) => (
                  <span key={`x${i}`} />
                ))}
                {Array.from({ length: days }, (_, i) => {
                  const date = `${m}-${String(i + 1).padStart(2, "0")}`;
                  const o = at(date);
                  const ring = date === today ? " ring-1 ring-[var(--color-accent)]" : "";
                  if (!o) return <span key={date} className={`rounded py-1 tabular-nums${date < today ? " g-muted" : ""}${ring}`}>{i + 1}</span>;
                  const main = o.day === date;
                  const mine = o.key === selected;
                  return (
                    <button
                      key={date}
                      type="button"
                      onClick={() => onSelect(o.key)}
                      title={`${s.occasions[o.key].name} · ${dateLabel(o.day, lang)}`}
                      aria-label={`${dateLabel(date, lang)} — ${s.occasions[o.key].name}`}
                      className={`rounded py-1 tabular-nums${main ? " font-semibold text-white" : ""}${ring}`}
                      style={{
                        background: main
                          ? "var(--color-accent)"
                          : mine
                            ? "color-mix(in srgb, var(--color-accent) 28%, transparent)"
                            : "var(--g-warn-bg)",
                      }}
                    >
                      {i + 1}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
