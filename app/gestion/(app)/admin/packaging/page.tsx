import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/gestion/auth";
import { dayLabel, mad, monthOf, monthRange, parseMonth, qty, today } from "@/lib/gestion/format";
import { getLang, getT } from "@/lib/gestion/lang";
import { getPackagingMonth, getPackagingReceipts, getPackagingSuppliers, getSalesRevenue } from "@/lib/gestion/queries";
import { addPackagingReceipt, deletePackagingReceipt } from "../../../actions";
import { ActionButton, ActionForm, Submit } from "../../../_components/forms";
import { Empty, Field, MonthNav, PageHeader, Section } from "../../../_components/ui";
import { PackagingTable, ReceiptDay } from "./packaging-table";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.packaging };
}

/**
 * The month's packaging inventory: opening stock + deliveries − closing
 * stock = what went out with the sales, valued at the month's average cost.
 * That consumption is a charge; the closing stock is what is left on hand.
 */
export default async function PackagingPage({ searchParams }: PageProps<"/gestion/admin/packaging">) {
  await requireAdmin();
  const month = parseMonth((await searchParams).month);
  const { from, to } = monthRange(month);
  const [rows, receipts, suppliers, revenue, lang, t] = await Promise.all([
    getPackagingMonth(month),
    getPackagingReceipts(month),
    getPackagingSuppliers(),
    getSalesRevenue(from, to),
    getLang(),
    getT(),
  ]);
  const items = rows.filter((r) => r.active);
  // A delivery in this month, dated today when it is this month.
  const defaultDate = month === monthOf() ? today() : from;

  return (
    <>
      <PageHeader title={t.nav.packaging} sub={t.packaging.sub}>
        <MonthNav month={month} path="/gestion/admin/packaging" />
        <Link href="/gestion/admin/packaging/items" className="g-btn g-btn-ghost g-btn-sm">
          {t.packaging.itemsBtn}
        </Link>
      </PageHeader>

      {!rows.length ? (
        <div className="g-panel max-w-xl">
          <h2 className="text-lg">{t.packaging.noItemsTitle}</h2>
          <p className="g-muted mt-2 text-sm">{t.packaging.noItemsText}</p>
          <Link href="/gestion/admin/packaging/items" className="g-btn mt-4">
            {t.packaging.noItemsBtn}
          </Link>
        </div>
      ) : (
        <>
          {/* Keyed on the month so switching months starts from that month's saved counts. */}
          <PackagingTable key={month} month={month} rows={rows} revenue={revenue} receipts={receipts.length} />

          <Section title={t.packaging.receiptsTitle}>
            <p className="g-muted mb-3 max-w-3xl text-sm">{t.packaging.receiptsHint}</p>
            {items.length > 0 && (
              <ActionForm action={addPackagingReceipt} className="g-card">
                <h3 className="mb-3 font-medium">{t.packaging.addReceipt}</h3>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <Field label={t.common.date}>
                    <input className="g-input" type="date" name="date" defaultValue={defaultDate} min={from} max={to} required />
                  </Field>
                  <Field label={t.packaging.supplier}>
                    <input className="g-input" name="supplier" list="packaging-suppliers" />
                    <datalist id="packaging-suppliers">
                      {suppliers.map((s) => (
                        <option key={s} value={s} />
                      ))}
                    </datalist>
                  </Field>
                  <Field label={t.common.notes} className="sm:col-span-2">
                    <input className="g-input" name="notes" />
                  </Field>
                </div>
                <div className="g-table-wrap mt-4">
                  <table className="g-table">
                    <thead>
                      <tr>
                        <th>{t.packaging.item}</th>
                        <th className="num">{t.common.quantity}</th>
                        <th className="num">{t.common.unitCostMad}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((i) => (
                        <tr key={i.id}>
                          <td>
                            {i.name} <span className="g-muted text-xs">{i.unit}</span>
                          </td>
                          <td className="num">
                            <input className="g-input w-24 text-end tabular-nums" name={`qty_${i.id}`} inputMode="decimal" aria-label={`${t.common.quantity} — ${i.name}`} />
                          </td>
                          <td className="num">
                            {/* Starts at the last price paid (the item's cost follows each delivery); editable. */}
                            <input
                              className="g-input w-24 text-end tabular-nums"
                              name={`cost_${i.id}`}
                              inputMode="decimal"
                              defaultValue={i.unit_cost}
                              aria-label={`${t.common.unitCostMad} — ${i.name}`}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-4">
                  <Submit>{t.packaging.addReceipt}</Submit>
                </div>
              </ActionForm>
            )}

            {receipts.length ? (
              <div className="g-table-wrap mt-4">
                <table className="g-table">
                  <thead>
                    <tr>
                      <th>{t.common.date}</th>
                      <th>{t.packaging.item}</th>
                      <th className="num">{t.common.qty}</th>
                      <th className="num">{t.common.unitCost}</th>
                      <th className="num">{t.common.total}</th>
                      <th>{t.packaging.supplier}</th>
                      <th>{t.common.notes}</th>
                      <th />
                    </tr>
                  </thead>
                  {[...Map.groupBy(receipts, (r) => r.date)].map(([date, day]) => (
                    <ReceiptDay key={date} label={dayLabel(date, lang)} lines={day.length} total={day.reduce((s, r) => s + r.qty * r.unit_cost, 0)}>
                      {day.map((r) => (
                        <tr key={r.id}>
                          <td />
                          <td>{r.name}</td>
                          <td className="num tabular-nums">
                            {qty(r.qty)} {r.unit}
                          </td>
                          <td className="num tabular-nums">{mad(r.unit_cost)}</td>
                          <td className="num tabular-nums">{mad(r.qty * r.unit_cost)}</td>
                          <td>{r.supplier ?? "—"}</td>
                          <td className="g-muted">{r.notes}</td>
                          <td className="text-end">
                            <ActionButton action={deletePackagingReceipt} fields={{ id: r.id }} confirm={t.packaging.confirmDeleteReceipt} className="g-link-danger">
                              {t.common.delete}
                            </ActionButton>
                          </td>
                        </tr>
                      ))}
                    </ReceiptDay>
                  ))}
                  <tfoot>
                    <tr>
                      <td colSpan={4}>{t.common.total}</td>
                      <td className="num">{mad(receipts.reduce((s, r) => s + r.qty * r.unit_cost, 0))}</td>
                      <td colSpan={3} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : (
              <div className="mt-4">
                <Empty>{t.packaging.emptyReceipts}</Empty>
              </div>
            )}
          </Section>
        </>
      )}
    </>
  );
}
