import type { attentionUnchecked } from "./queries";
import type { unexplainedGapsUnchecked } from "./controls";
import { dayLabel, mad } from "./format";
import { fill, type Dict, type Lang } from "./i18n";

export type TodoItem = { href: string; text: string; bad?: boolean };

/** The "to deal with" lines, shared by the Today page and the weekly email. */
export function todoItems(
  att: Awaited<ReturnType<typeof attentionUnchecked>>,
  gaps: Awaited<ReturnType<typeof unexplainedGapsUnchecked>>,
  low: number,
  t: Dict,
  lang: Lang,
): TodoItem[] {
  return [
    ...(att.late ? [{ href: "/gestion/orders", text: fill(t.today.attLate, { n: att.late }), bad: true }] : []),
    ...(att.short.days ? [{ href: "/gestion/admin/cash", text: fill(t.today.attShort, { n: att.short.days, amount: mad(att.short.amount) }), bad: true }] : []),
    ...(att.uncounted.length ? [{ href: "/gestion/admin/cash", text: fill(t.today.attUncounted, { days: att.uncounted.map((d) => dayLabel(d, lang)).join(", ") }) }] : []),
    ...gaps.map((g) => ({ href: `/gestion/stock-control/${g.id}`, text: fill(t.today.attGaps, { label: g.label, n: g.n }), bad: true })),
    ...(att.debtors ? [{ href: "/gestion/customers", text: fill(t.today.attDebt, { n: att.debtors, amount: mad(att.old_debt) }) }] : []),
    ...(att.unpaid_purchases ? [{ href: "/gestion/admin/purchases", text: fill(t.today.attPurchases, { n: att.unpaid_purchases, amount: mad(att.unpaid_purchases_total) }) }] : []),
    ...(low ? [{ href: "/gestion/stock", text: fill(t.today.attLow, { n: low }) }] : []),
  ];
}
