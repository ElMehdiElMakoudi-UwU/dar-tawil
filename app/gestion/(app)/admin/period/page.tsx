import type { Metadata } from "next";
import { requireAdmin } from "@/lib/gestion/auth";
import Link from "next/link";
import { dateLabel, monthOf, today } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import { getBilanPeriods, getPeriodReport } from "@/lib/gestion/queries";
import { deletePeriodCounts } from "../../../actions";
import { ActionButton } from "../../../_components/forms";
import { Empty, Field, PageHeader, Section } from "../../../_components/ui";
import { PeriodTable } from "./period-table";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.period };
}

const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/**
 * Pick two dates, count each product at both ends: with the deliveries
 * logged in between, start + deliveries − end is what left the shop, and at
 * each product's price and cost that is what the period earned.
 */
export default async function PeriodPage({ searchParams }: PageProps<"/gestion/admin/period">) {
  await requireAdmin();
  const sp = await searchParams;
  let from = isDate(sp.from) ? sp.from : `${monthOf()}-01`;
  let to = isDate(sp.to) ? sp.to : today();
  if (to < from) [from, to] = [to, from];

  const [rows, saved, lang, t] = await Promise.all([getPeriodReport(from, to), getBilanPeriods(), getLang(), getT()]);

  return (
    <>
      <PageHeader title={t.nav.period} sub={t.period.sub} />

      <form method="get" className="g-panel mb-6 flex flex-wrap items-end gap-3">
        <Field label={t.period.from}>
          <input type="date" name="from" defaultValue={from} className="g-input" required />
        </Field>
        <Field label={t.period.to}>
          <input type="date" name="to" defaultValue={to} className="g-input" required />
        </Field>
        <button type="submit" className="g-btn">
          {t.period.show}
        </button>
      </form>

      {rows.length ? (
        // Keyed on the period so switching dates starts from that period's saved counts.
        <PeriodTable key={`${from}_${to}`} from={from} to={to} rows={rows} />
      ) : (
        <Empty>{t.period.empty}</Empty>
      )}

      <Section title={t.period.savedTitle}>
        {saved.length ? (
          <div className="g-table-wrap">
            <table className="g-table">
              <thead>
                <tr>
                  <th>{t.period.from}</th>
                  <th>{t.period.to}</th>
                  <th className="num">{t.common.product}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {saved.map((b) => (
                  <tr key={`${b.from}_${b.to}`}>
                    <td>{dateLabel(b.from, lang)}</td>
                    <td>{dateLabel(b.to, lang)}</td>
                    <td className="num tabular-nums">{b.counted}</td>
                    <td className="text-end whitespace-nowrap">
                      {b.from === from && b.to === to ? (
                        <span className="g-muted text-sm">{t.period.current}</span>
                      ) : (
                        <Link href={`/gestion/admin/period?from=${b.from}&to=${b.to}`} className="g-btn g-btn-ghost g-btn-sm">
                          {t.period.edit}
                        </Link>
                      )}
                      <span className="mx-2" />
                      <ActionButton
                        action={deletePeriodCounts}
                        fields={{ from: b.from, to: b.to }}
                        confirm={fill(t.period.confirmDelete, { from: dateLabel(b.from, lang), to: dateLabel(b.to, lang) })}
                        className="g-link-danger"
                      >
                        {t.common.delete}
                      </ActionButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{t.period.savedEmpty}</Empty>
        )}
      </Section>
    </>
  );
}
