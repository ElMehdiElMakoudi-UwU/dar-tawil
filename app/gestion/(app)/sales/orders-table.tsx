import Link from "next/link";
import { Fragment } from "react";
import { dayLabel, mad, qty, longDayLabel } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import type { SaleRow } from "@/lib/gestion/queries";
import { deleteSale, deleteWholeSale, setOrderPaid } from "../../actions";
import { ActionButton } from "../../_components/forms";
import { Paid } from "../../_components/ui";

/**
 * Sales grouped by order. With byDay, orders are also grouped under a heading
 * row per date with that day's total. Profit and delete only render for admins.
 */
export async function OrdersTable({ rows, isAdmin, byDay = false }: { rows: SaleRow[]; isAdmin: boolean; byDay?: boolean }) {
  const [lang, t] = await Promise.all([getLang(), getT()]);
  const orders = new Map<string, SaleRow[]>();
  for (const r of rows) orders.set(r.order_no, [...(orders.get(r.order_no) ?? []), r]);

  // Rows come sorted by date, so orders of one day sit together.
  const days = new Map<string, { total: number; profit: number; orders: Set<string> }>();
  for (const r of rows) {
    const d = days.get(r.date) ?? { total: 0, profit: 0, orders: new Set<string>() };
    d.total += r.total;
    d.profit += r.profit ?? 0;
    d.orders.add(r.order_no);
    days.set(r.date, d);
  }
  const cols = isAdmin ? 7 : 6;

  let total = 0;
  let profit = 0;
  let lastDay: string | null = null;

  return (
    <div className="g-table-wrap">
      <table className="g-table">
        <thead>
          <tr>
            <th>{t.orders.order}</th>
            <th>{t.common.customer}</th>
            <th>{t.orders.items}</th>
            <th className="num">{t.common.totalMad}</th>
            {isAdmin && <th className="num">{t.common.profit}</th>}
            <th>{t.common.payment}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {[...orders.entries()].map(([no, lines]) => {
            const first = lines[0];
            const orderTotal = lines.reduce((s, l) => s + l.total, 0);
            const orderProfit = lines.reduce((s, l) => s + (l.profit ?? 0), 0);
            const paid = lines.every((l) => l.paid);
            total += orderTotal;
            profit += orderProfit;
            const day = byDay && first.date !== lastDay ? days.get(first.date) : undefined;
            lastDay = first.date;
            return (
              <Fragment key={no}>
              {day && (
                <tr className="g-day-row">
                  <td colSpan={3}>
                    <span className="font-semibold first-letter:uppercase inline-block">{longDayLabel(first.date, lang)}</span>
                    <span className="g-muted text-xs"> · {fill(t.orders.count, { n: day.orders.size })}</span>
                  </td>
                  <td className={`num font-semibold ${day.total < 0 ? "g-neg" : ""}`}>{mad(day.total)}</td>
                  {isAdmin && <td className={`num ${day.profit < 0 ? "g-neg" : ""}`}>{mad(day.profit)}</td>}
                  <td colSpan={cols - (isAdmin ? 5 : 4)} />
                </tr>
              )}
              <tr>
                <td className="whitespace-nowrap">
                  <Link href={`/gestion/sales/${no}`} className="font-medium underline decoration-[var(--g-line)] underline-offset-4">
                    {no}
                  </Link>
                  <br />
                  <span className="g-muted text-xs">
                    {dayLabel(first.date, lang)} · {first.created_by ?? "—"}
                  </span>
                  {first.return_of_no && (
                    <div>
                      <span className="g-badge g-badge-warn">{fill(t.sale.returnOf, { no: first.return_of_no })}</span>
                    </div>
                  )}
                  {first.invoice_no && <div className="g-muted text-xs">{first.invoice_no}</div>}
                </td>
                <td>
                  {first.customer ?? <span className="g-muted">{t.common.walkIn}</span>}
                  {first.channel && <div className="g-muted text-xs">{first.channel}</div>}
                </td>
                <td>
                  <ul className="space-y-0.5">
                    {lines.map((l) => (
                      <li key={l.id} className="flex items-baseline gap-2">
                        {/* Its own direction, so "2 pc × Dates" keeps its order in Arabic. */}
                        <span dir="auto">
                          {qty(l.qty)}
                          {l.unit !== "U" && ` ${l.unit}`} × {l.product}
                          <span className="g-muted text-xs">
                            {" "}
                            @ {mad(l.unit_price)}
                            {l.discount_pct > 0 && ` −${qty(l.discount_pct)}%`}
                          </span>
                        </span>
                        {isAdmin && (
                          <ActionButton
                            action={deleteSale}
                            fields={{ id: l.id }}
                            confirm={fill(t.orders.confirmDeleteLine, { line: `${qty(l.qty)}${l.unit !== "U" ? ` ${l.unit}` : ""} × ${l.product}`, no })}
                            className="g-link-danger"
                          >
                            ✕
                          </ActionButton>
                        )}
                      </li>
                    ))}
                  </ul>
                </td>
                <td className={`num font-medium ${orderTotal < 0 ? "g-neg" : ""}`}>{mad(orderTotal)}</td>
                {isAdmin && <td className={`num ${orderProfit < 0 ? "g-neg" : ""}`}>{mad(orderProfit)}</td>}
                <td>
                  {first.return_of_no ? <span className="g-badge g-badge-muted">{t.sale.refunded}</span> : <Paid paid={paid} />}
                  {!paid && first.received > 0 && (
                    <div className="g-muted text-xs tabular-nums">
                      {fill(t.orders.received, { amount: mad(first.received), rest: mad(Math.max(orderTotal - first.received, 0)) })}
                    </div>
                  )}
                  {first.payment && <div className="g-muted text-xs">{first.payment}</div>}
                </td>
                <td className="text-end">
                  <a
                    href={`/gestion/print/receipt/${encodeURIComponent(no)}?print=1`}
                    target="_blank"
                    rel="noopener"
                    className="g-btn g-btn-ghost g-btn-sm me-2"
                    title={t.sale.printReceipt}
                    aria-label={t.sale.printReceipt}
                  >
                    🖨
                  </a>
                  {first.return_of_no ? null : !paid ? (
                    <ActionButton action={setOrderPaid} fields={{ order_no: no, paid: "true" }}>
                      {t.common.markPaid}
                    </ActionButton>
                  ) : (
                    isAdmin && (
                      <ActionButton
                        action={setOrderPaid}
                        fields={{ order_no: no, paid: "false" }}
                        confirm={fill(t.orders.confirmUnpay, { no })}
                      >
                        {t.common.unpay}
                      </ActionButton>
                    )
                  )}
                  {isAdmin && !first.invoice_no && (
                    <ActionButton
                      action={deleteWholeSale}
                      fields={{ order_no: no }}
                      confirm={fill(t.orders.confirmDeleteSale, { no })}
                      className="g-btn g-btn-ghost g-btn-sm g-link-danger ms-2"
                    >
                      {t.common.delete}
                    </ActionButton>
                  )}
                </td>
              </tr>
              </Fragment>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={3}>
              {fill(t.orders.count, { n: orders.size })}
            </td>
            <td className="num">{mad(total)}</td>
            {isAdmin && <td className="num">{mad(profit)}</td>}
            <td colSpan={2} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
