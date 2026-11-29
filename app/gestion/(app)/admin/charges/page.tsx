import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { requireAdmin } from "@/lib/gestion/auth";
import { chargePeriods, chargeTotals, monthlyAmount, monthlyAverages, type Charge, type ChargeKind, type ChargeMonth } from "@/lib/gestion/charges";
import { mad, monthLabel, monthRange, parseMonth, pct, shiftMonth } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import { getChargeMonths, getCharges, getLists, getPackagingMonths, getSalesRevenue, getStaffMonthly } from "@/lib/gestion/queries";
import { deleteCharge, saveCharge, saveChargeMonth } from "../../../actions";
import { ActionButton, ActionForm, Submit } from "../../../_components/forms";
import { Empty, Field, MonthNav, PageHeader, Section, Select, Stat } from "../../../_components/ui";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.charges };
}

/**
 * The register of what running the shop costs: fixed charges (an amount per
 * month, quarter or year), variable ones (a % of revenue) and monthly ones
 * (an amount that changes every month, such as ads). The break-even page
 * works from it.
 */
export default async function ChargesPage({ searchParams }: PageProps<"/gestion/admin/charges">) {
  await requireAdmin();
  const month = parseMonth((await searchParams).month);
  const [charges, staff, packagingMonths, chargeMonths, lists, lang, t] = await Promise.all([
    getCharges(),
    getStaffMonthly(),
    getPackagingMonths(),
    getChargeMonths(shiftMonth(month, -2), month),
    getLists(),
    getLang(),
    getT(),
  ]);
  const monthly = charges.filter((c) => c.kind === "monthly");
  const avg = monthlyAverages(charges, chargeMonths);
  // The latest month whose packaging was counted at both ends: what it really cost, as a share of sales.
  const lastPack = packagingMonths[packagingMonths.length - 1];
  const packRevenue = lastPack ? await getSalesRevenue(monthRange(lastPack.month).from, monthRange(lastPack.month).to) : 0;
  const totals = chargeTotals(charges, month);
  const fixed = charges.filter((c) => c.kind === "fixed");
  const variable = charges.filter((c) => c.kind === "variable");
  const activeCount = (list: Charge[]) => list.filter((c) => c.active).length;

  return (
    <>
      <PageHeader title={t.nav.charges} sub={t.charges.sub}>
        <Link href="/gestion/admin/break-even" className="g-btn g-btn-sm">
          {t.charges.toBreakEven}
        </Link>
      </PageHeader>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t.charges.kpiFixed} value={mad(totals.fixed)} note={fill(t.charges.kpiFixedNote, { n: activeCount(fixed) })} />
        <Stat label={t.charges.kpiMonthly} value={mad(avg.total)} note={fill(t.charges.kpiMonthlyNote, { n: activeCount(monthly) })} />
        <Stat
          label={t.charges.kpiStaff}
          value={mad(staff.amount)}
          note={
            <>
              {fill(t.charges.kpiStaffNote, { n: staff.n })} ·{" "}
              <Link href="/gestion/admin/payroll" className="underline">
                {t.charges.staffLink}
              </Link>
            </>
          }
        />
        <Stat label={t.charges.kpiVariable} value={pct(totals.variableRate)} note={fill(t.charges.kpiVariableNote, { n: activeCount(variable) })} />
      </div>

      <ChargeList kind="fixed" title={t.charges.fixedTitle} hint={t.charges.fixedHint} list={fixed} empty={t.charges.emptyFixed} add={t.charges.addFixed} />
      <ChargeList
        kind="monthly"
        title={t.charges.monthlyTitle}
        hint={t.charges.monthlyHint}
        list={monthly}
        empty={t.charges.emptyMonthly}
        add={t.charges.addMonthly}
        categories={lists.expense_category}
        summaryOf={(c) => {
          const a = avg.per.find((p) => p.charge.id === c.id);
          return [c.expense_category ? fill(t.charges.linked, { cat: c.expense_category }) : null, a ? fill(t.charges.avg3, { amount: mad(a.average) }) : null]
            .filter(Boolean)
            .join(" · ");
        }}
        extra={monthly.length ? <MonthlyGrid charges={monthly} months={chargeMonths} month={month} /> : null}
      />
      <ChargeList
        kind="variable"
        title={t.charges.variableTitle}
        hint={t.charges.variableHint}
        list={variable}
        empty={t.charges.emptyVariable}
        add={t.charges.addVariable}
        extra={
          lastPack && packRevenue > 0 ? (
            <p className="g-panel mb-3 max-w-3xl text-sm">
              {fill(t.charges.packagingMeasured, { month: monthLabel(lastPack.month, lang), pct: pct(lastPack.used / packRevenue) })}{" "}
              <Link href={`/gestion/admin/packaging?month=${lastPack.month}`} className="underline underline-offset-4">
                {t.charges.packagingLink}
              </Link>
            </p>
          ) : null
        }
      />
    </>
  );
}

async function ChargeList({
  kind,
  title,
  hint,
  list,
  empty,
  add,
  extra,
  categories = [],
  summaryOf,
}: {
  kind: ChargeKind;
  title: string;
  hint: string;
  list: Charge[];
  empty: string;
  add: string;
  extra?: ReactNode;
  categories?: string[];
  summaryOf?: (c: Charge) => ReactNode;
}) {
  const [lang, t] = await Promise.all([getLang(), getT()]);
  return (
    <Section title={title}>
      <p className="g-muted mb-3 max-w-3xl text-sm">{hint}</p>
      {extra}
      {list.length ? (
        <div className="space-y-2">
          {list.map((c) => (
            <details key={c.id} className="g-card py-3">
              <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-2">
                <span className={c.active ? "font-medium" : "g-muted"}>
                  {c.name}
                  {!c.active && <span className="g-badge g-badge-muted ms-2">{t.charges.off}</span>}
                  {c.notes && <span className="g-muted font-normal"> · {c.notes}</span>}
                  {(c.start_month || c.end_month) && (
                    <span className="g-badge g-badge-muted ms-2">
                      {[c.start_month && fill(t.charges.since, { month: monthLabel(c.start_month, lang) }), c.end_month && fill(t.charges.until, { month: monthLabel(c.end_month, lang) })]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </span>
                <span className="g-muted text-sm tabular-nums">
                  {summaryOf ? (
                    summaryOf(c)
                  ) : c.kind === "fixed" ? (
                    <>
                      <bdi dir="ltr">{mad(c.amount)}</bdi> {t.charges.every[c.period]}
                      {c.period !== "month" && <> · {fill(t.charges.perMonth, { amount: mad(monthlyAmount(c)) })}</>}
                    </>
                  ) : (
                    fill(t.charges.ofRevenue, { pct: pct((c.rate ?? 0) / 100) })
                  )}
                </span>
              </summary>
              <ActionForm action={saveCharge} keep className="mt-4">
                <ChargeFields kind={kind} c={c} categories={categories} />
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Submit>{t.common.save}</Submit>
                </div>
              </ActionForm>
              <div className="mt-3 text-end">
                <ActionButton action={deleteCharge} fields={{ id: c.id }} confirm={t.charges.confirmDelete} className="g-link-danger">
                  {t.common.delete}
                </ActionButton>
              </div>
            </details>
          ))}
        </div>
      ) : (
        <Empty>{empty}</Empty>
      )}
      <ActionForm action={saveCharge} className="g-card mt-4">
        <h3 className="mb-3 font-medium">{add}</h3>
        <ChargeFields kind={kind} categories={categories} />
        <div className="mt-4">
          <Submit>{t.common.add}</Submit>
        </div>
      </ActionForm>
    </Section>
  );
}

async function ChargeFields({ kind, c, categories = [] }: { kind: ChargeKind; c?: Charge; categories?: string[] }) {
  const t = await getT();
  const periods = chargePeriods.map((value) => ({ value, label: t.charges.periods[value] }));
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {c && <input type="hidden" name="id" value={c.id} />}
      <input type="hidden" name="kind" value={kind} />
      <Field label={t.common.name}>
        <input
          className="g-input"
          name="name"
          defaultValue={c?.name}
          required
          placeholder={kind === "fixed" ? t.charges.namePhFixed : kind === "monthly" ? t.charges.namePhMonthly : t.charges.namePhVariable}
        />
      </Field>
      {kind === "fixed" ? (
        <>
          <Field label={t.charges.amountMad}>
            <input className="g-input" name="amount" inputMode="decimal" defaultValue={c?.amount ?? ""} required />
          </Field>
          <Field label={t.charges.period}>
            <Select name="period" options={periods} defaultValue={c?.period ?? "month"} blank={false} />
          </Field>
        </>
      ) : kind === "monthly" ? (
        <Field label={t.charges.fromExpenses}>
          <Select name="expense_category" options={categories} defaultValue={c?.expense_category} blank={t.charges.manual} />
        </Field>
      ) : (
        <Field label={t.charges.ratePct}>
          <input className="g-input" name="rate" inputMode="decimal" defaultValue={c?.rate ?? ""} required placeholder="2.5" />
        </Field>
      )}
      <Field label={t.common.notes} className={kind === "variable" ? "sm:col-span-2" : kind === "monthly" ? "lg:col-span-2" : ""}>
        <input className="g-input" name="notes" defaultValue={c?.notes ?? ""} />
      </Field>
      <Field label={t.charges.fromMonth}>
        <input className="g-input" type="month" name="start_month" defaultValue={c?.start_month ?? ""} />
      </Field>
      <Field label={t.charges.toMonth}>
        <input className="g-input" type="month" name="end_month" defaultValue={c?.end_month ?? ""} />
      </Field>
      {c && (
        <label className="flex items-center gap-2 sm:col-span-2">
          <input type="checkbox" name="active" defaultChecked={c.active} className="size-4 accent-[var(--color-accent)]" />
          {t.charges.stillActive}
        </label>
      )}
    </div>
  );
}

/** The monthly charges' amounts: this month to type in, the month before and the 3-month average. */
async function MonthlyGrid({ charges, months, month }: { charges: Charge[]; months: ChargeMonth[]; month: string }) {
  const [lang, t] = await Promise.all([getLang(), getT()]);
  const prev = shiftMonth(month, -1);
  const amountOf = (c: Charge, m: string) => months.find((r) => r.charge_id === c.id && r.month === m)?.amount;
  const avgOf = (c: Charge) => {
    const rows = months.filter((r) => r.charge_id === c.id);
    return rows.length ? rows.reduce((s, r) => s + r.amount, 0) / rows.length : null;
  };
  return (
    <div className="mb-4">
      <div className="mb-2 flex justify-end">
        <MonthNav month={month} path="/gestion/admin/charges" />
      </div>
      <div className="g-table-wrap">
        <table className="g-table">
          <thead>
            <tr>
              <th>{t.common.name}</th>
              <th>{monthLabel(month, lang)}</th>
              <th className="num">{t.charges.colPrev}</th>
              <th className="num">{t.charges.colAvg3}</th>
            </tr>
          </thead>
          <tbody>
            {charges.map((c) => (
              <tr key={c.id}>
                <td className={c.active ? "font-medium" : "g-muted"}>
                  {c.name}
                  {c.expense_category && <div className="g-muted text-xs font-normal">{fill(t.charges.linked, { cat: c.expense_category })}</div>}
                </td>
                <td>
                  {c.expense_category ? (
                    <span className="tabular-nums">{mad(amountOf(c, month) ?? 0)}</span>
                  ) : (
                    <ActionForm key={`${c.id}-${month}`} action={saveChargeMonth} keep className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="charge_id" value={c.id} />
                      <input type="hidden" name="month" value={month} />
                      <input className="g-input w-32" name="amount" inputMode="decimal" defaultValue={amountOf(c, month) ?? ""} placeholder="0.00" />
                      <Submit className="g-btn g-btn-sm">{t.common.save}</Submit>
                    </ActionForm>
                  )}
                </td>
                <td className="num">{mad(amountOf(c, prev))}</td>
                <td className="num">{mad(avgOf(c))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
