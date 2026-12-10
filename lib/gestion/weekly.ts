import "server-only";
import { siteUrl } from "../env";
import { todoItems } from "./attention";
import { addDays } from "./bilan";
import { unexplainedGapsUnchecked } from "./controls";
import { dayLabel, mad, monthLabel, monthRange, pct, today } from "./format";
import { dictionaries, fill, langDir, type Lang } from "./i18n";
import { attentionUnchecked, cashDaysUnchecked, monthlyTargetUnchecked, salesTotalsUnchecked, weekDetailsUnchecked } from "./queries";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const change = (now: number, before: number) => (before ? `${now >= before ? "+" : ""}${(((now - before) / Math.abs(before)) * 100).toFixed(0)}%` : null);

/**
 * The weekly summary for the 7 days ending `end` (yesterday by default, so a
 * Monday-morning send covers Monday to Sunday). No access check: its callers
 * (the secret-protected route, an admin action) check first.
 */
export async function weeklyEmail(lang: Lang, end = addDays(today(), -1)) {
  const t = dictionaries[lang];
  const from = addDays(end, -6);
  const monthStart = monthRange(end.slice(0, 7)).from;
  const [week, prev, details, att, gaps, target, month] = await Promise.all([
    salesTotalsUnchecked(from, end),
    salesTotalsUnchecked(addDays(from, -7), addDays(from, -1)),
    weekDetailsUnchecked(from, end),
    attentionUnchecked(),
    unexplainedGapsUnchecked(),
    monthlyTargetUnchecked(),
    salesTotalsUnchecked(monthStart, end),
  ]);
  const w = t.weekly;
  const range = { from: dayLabel(from, lang), to: dayLabel(end, lang) };
  const margin = week.revenue - week.cogs;
  const todo = todoItems(att, gaps, details.low, t, lang);

  const figures: [string, string, string | null][] = [
    [w.revenue, `${mad(week.revenue)} ${t.cur}`, change(week.revenue, prev.revenue)],
    [w.sales, String(week.tickets), change(week.tickets, prev.tickets)],
    [w.avgTicket, week.tickets ? `${mad(week.revenue / week.tickets)} ${t.cur}` : "—", null],
    [w.margin, `${mad(margin)} ${t.cur} (${week.revenue ? pct(margin / week.revenue) : "—"})`, change(margin, prev.revenue - prev.cogs)],
    [w.expenses, `${mad(details.expenses)} ${t.cur}`, null],
    [w.payroll, `${mad(details.payroll)} ${t.cur}`, null],
    [w.owed, `${mad(details.owed)} ${t.cur}`, null],
  ];
  const targetLine = target ? fill(w.target, { month: monthLabel(end.slice(0, 7), lang), done: mad(month.revenue), target: mad(target), pct: pct(month.revenue / target) }) : null;

  const subject = fill(w.subject, range);
  const link = `${siteUrl}/gestion`;
  const td = 'style="padding:6px 0;border-bottom:1px solid #eee"';
  const html = `<!doctype html><html lang="${lang}" dir="${langDir[lang]}"><body style="font-family:Arial,sans-serif;color:#2b211a;max-width:560px;margin:auto;padding:16px">
<h2 style="margin:0">${esc(w.title)}</h2>
<p style="color:#6f6356;margin:4px 0 16px">${esc(fill(w.period, range))}</p>
<table style="width:100%;border-collapse:collapse">${figures
    .map(([k, v, d]) => `<tr><td ${td}>${esc(k)}</td><td ${td} align="${langDir[lang] === "rtl" ? "left" : "right"}"><b>${esc(v)}</b>${d ? ` <span style="color:#6f6356">${esc(fill(w.vsPrev, { delta: d }))}</span>` : ""}</td></tr>`)
    .join("")}</table>
${targetLine ? `<p style="margin:16px 0 0"><b>${esc(targetLine)}</b></p>` : ""}
${details.top.length ? `<h3 style="margin:20px 0 6px">${esc(w.topTitle)}</h3><ol style="margin:0;padding-inline-start:20px">${details.top.map((p) => `<li>${esc(p.name)} — ${mad(p.revenue)} ${t.cur}</li>`).join("")}</ol>` : ""}
<h3 style="margin:20px 0 6px">${esc(t.today.attention)}</h3>
${todo.length ? `<ul style="margin:0;padding-inline-start:20px">${todo.map((i) => `<li style="${i.bad ? "color:#a23b2a" : ""}"><a href="${link}${i.href.slice("/gestion".length)}" style="color:inherit">${esc(i.text)}</a></li>`).join("")}</ul>` : `<p>${esc(t.today.allClear)}</p>`}
<p style="margin:24px 0"><a href="${link}" style="background:#2b211a;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">${esc(w.open)}</a></p>
<p style="color:#9a8f82;font-size:12px">${esc(w.footer)}</p>
</body></html>`;
  const text = [
    w.title, fill(w.period, range), "",
    ...figures.map(([k, v, d]) => `${k}: ${v}${d ? ` (${fill(w.vsPrev, { delta: d })})` : ""}`),
    ...(targetLine ? ["", targetLine] : []),
    "", t.today.attention, ...(todo.length ? todo.map((i) => `- ${i.text}`) : [t.today.allClear]),
    "", link,
  ].join("\n");
  return { subject, html, text };
}

/**
 * The till-closing report sent to the admins when a day's cash is counted:
 * the day's sales, the cash expected (by cashier) against what was counted.
 * No access check: saveCount checks first.
 */
export async function tillEmail(lang: Lang, day: string, closedBy: string) {
  const t = dictionaries[lang];
  const m = t.tillMail;
  const [sales, [d]] = await Promise.all([salesTotalsUnchecked(day, day), cashDaysUnchecked(day, day)]);
  const expected = d?.expected ?? 0;
  const counted = d?.counted ?? 0;
  const gap = d?.gap ?? counted - expected;
  const date = dayLabel(day, lang);

  const figures: [string, string, boolean?][] = [
    [m.closedBy, closedBy],
    [t.weekly.revenue, `${mad(sales.revenue)} ${t.cur}`],
    [t.weekly.sales, String(sales.tickets)],
    [t.cash.opening, `${mad(d?.opening ?? 0)} ${t.cur}`],
    [t.cash.cashSales, `${mad(d?.cash_sales ?? 0)} ${t.cur}`],
    ...(d?.by ?? []).map(({ name, amount }): [string, string] => [`  · ${name ?? "—"}`, `${mad(amount)} ${t.cur}`]),
    [t.cash.tillOut, `${mad(-(d?.till_out ?? 0))} ${t.cur}`],
    [t.cash.expected, `${mad(expected)} ${t.cur}`],
    [t.cash.counted, `${mad(counted)} ${t.cur}`],
    [t.cash.difference, Math.abs(gap) < 0.005 ? t.cash.matches : `${gap > 0 ? "+" : ""}${mad(gap)} ${t.cur}`, gap < -0.005],
    ...(d?.float_left != null ? [[t.cash.floatLeft, `${mad(d.float_left)} ${t.cur}`], [t.cash.handed, `${mad(counted - d.float_left)} ${t.cur}`]] as [string, string][] : []),
    ...(d?.notes ? [[t.common.notes, d.notes] as [string, string]] : []),
  ];

  const subject = fill(m.subject, { date });
  const link = `${siteUrl}/gestion/admin/cash`;
  const td = 'style="padding:6px 0;border-bottom:1px solid #eee"';
  const html = `<!doctype html><html lang="${lang}" dir="${langDir[lang]}"><body style="font-family:Arial,sans-serif;color:#2b211a;max-width:560px;margin:auto;padding:16px">
<h2 style="margin:0">${esc(t.cash.closeTill)}</h2>
<p style="color:#6f6356;margin:4px 0 16px">${esc(date)}</p>
<table style="width:100%;border-collapse:collapse">${figures
    .map(([k, v, bad]) => `<tr><td ${td}>${esc(k)}</td><td ${td} align="${langDir[lang] === "rtl" ? "left" : "right"}"><b${bad ? ' style="color:#a23b2a"' : ""}>${esc(v)}</b></td></tr>`)
    .join("")}</table>
<p style="margin:24px 0"><a href="${link}" style="background:#2b211a;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">${esc(t.weekly.open)}</a></p>
<p style="color:#9a8f82;font-size:12px">${esc(m.footer)}</p>
</body></html>`;
  const text = [t.cash.closeTill, date, "", ...figures.map(([k, v]) => `${k}: ${v}`), "", link].join("\n");
  return { subject, html, text };
}
