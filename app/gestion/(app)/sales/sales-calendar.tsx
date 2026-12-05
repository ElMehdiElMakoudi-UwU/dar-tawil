import type { CSSProperties } from "react";
import Link from "next/link";
import { mad, monthRange, today, weekdayNames } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import type { SaleRow } from "@/lib/gestion/queries";

/**
 * The month as a Monday-first calendar, each day with its sales total and
 * order count. A day with sales links to the page narrowed to that day;
 * the selected day links back to the whole month.
 */
const wholeFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const whole = (n: number) => wholeFmt.format(Math.round(n));

export async function SalesCalendar({ month, rows, selected }: { month: string; rows: SaleRow[]; selected: string | null }) {
  const [lang, t] = await Promise.all([getLang(), getT()]);

  const days = new Map<string, { total: number; orders: Set<string> }>();
  for (const r of rows) {
    const d = days.get(r.date) ?? { total: 0, orders: new Set<string>() };
    d.total += r.total;
    d.orders.add(r.order_no);
    days.set(r.date, d);
  }
  const best = Math.max(0, ...[...days.values()].map((d) => d.total));

  const { to } = monthRange(month);
  const length = Number(to.slice(8));
  const [y, m] = month.split("-").map(Number);
  // getUTCDay: 0 = Sunday; shift so Monday is the first column.
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const now = today();

  return (
    <section className="g-card mb-6" aria-label={t.sales.calendar}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">{t.sales.calendar}</h2>
        <p className="g-muted text-xs">{t.sales.calendarHint}</p>
      </div>
      <div className="g-cal">
        {weekdayNames(lang).map((w) => (
          <div key={w} className="g-cal-head">
            {w}
          </div>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <div key={`pad-${i}`} className="g-cal-pad" aria-hidden />
        ))}
        {Array.from({ length }, (_, i) => {
          const date = `${month}-${String(i + 1).padStart(2, "0")}`;
          const day = days.get(date);
          const isToday = date === now;
          const body = (
            <>
              <span className="g-cal-num">{i + 1}</span>
              {day && (
                <>
                  <bdi dir="ltr" className={`g-cal-total ${day.total < 0 ? "g-neg" : ""}`}>
                    <span className="g-cal-full">{mad(day.total)}</span>
                    {/* Narrow screens: whole dirhams, so the figure fits the cell. */}
                    <span className="g-cal-short">{whole(day.total)}</span>
                  </bdi>
                  <span className="g-cal-count">{fill(t.orders.count, { n: day.orders.size })}</span>
                </>
              )}
            </>
          );
          // Busier days get a stronger tint, up to the month's best day.
          const level = day && best > 0 ? Math.max(day.total, 0) / best : 0;
          return day ? (
            <Link
              key={date}
              href={`/gestion/sales?${new URLSearchParams(date === selected ? { month } : { month, day: date })}`}
              scroll={false}
              className="g-cal-day g-cal-has"
              data-today={isToday || undefined}
              aria-current={date === selected ? "date" : undefined}
              style={{ "--g-cal-level": level.toFixed(2) } as CSSProperties}
            >
              {body}
            </Link>
          ) : (
            <div key={date} className="g-cal-day" data-today={isToday || undefined}>
              {body}
            </div>
          );
        })}
      </div>
    </section>
  );
}
