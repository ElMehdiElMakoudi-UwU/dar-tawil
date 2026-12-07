import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/gestion/auth";
import { dayLabel, mad, qty } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { getLang, getT } from "@/lib/gestion/lang";
import { getRestockRows } from "@/lib/gestion/queries";
import { restock } from "@/lib/gestion/restock";
import { Empty, PageHeader, Section, Stat } from "../../../_components/ui";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.restock };
}

const windows = [14, 28, 56, 90];

export default async function RestockPage({ searchParams }: PageProps<"/gestion/admin/restock">) {
  await requireAdmin();
  const sp = await searchParams;
  const days = windows.includes(Number(sp.days)) ? Number(sp.days) : 28;
  const rawCover = Number(sp.cover);
  const cover = Number.isInteger(rawCover) && rawCover > 0 && rawCover <= 180 ? rawCover : 14;
  const [rows, lang, t] = await Promise.all([getRestockRows(days), getLang(), getT()]);

  const all = rows.map((r) => ({ ...r, ...restock(r, days, cover) }));
  // Soonest to run out first; products that don't sell (no days-left figure) last.
  const order = all.filter((r) => r.suggest > 0).sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));
  const sleeping = all.filter((r) => r.in_stock > 0 && r.sold <= 0).sort((a, b) => b.in_stock * b.unit_cost - a.in_stock * a.unit_cost);
  const orderCost = order.reduce((s, r) => s + r.suggest * r.unit_cost, 0);
  const sleepingValue = sleeping.reduce((s, r) => s + r.in_stock * r.unit_cost, 0);

  return (
    <>
      <PageHeader title={t.nav.restock} sub={t.restock.sub}>
        <form method="get" className="flex flex-wrap items-end gap-2">
          <label className="block">
            <span className="g-label">{t.restock.window}</span>
            <select name="days" defaultValue={days} className="g-input">
              {windows.map((n) => (
                <option key={n} value={n}>
                  {fill(t.restock.days, { n })}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="g-label">{t.restock.cover}</span>
            <input name="cover" type="number" min={1} max={180} defaultValue={cover} className="g-input w-24" />
          </label>
          <button type="submit" className="g-btn g-btn-ghost">
            {t.restock.show}
          </button>
        </form>
      </PageHeader>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t.restock.toOrder} value={order.length} tone={order.length ? "bad" : undefined} />
        <Stat label={t.restock.estCost} value={mad(orderCost)} />
        <Stat label={t.restock.sleepingValue} value={mad(sleepingValue)} note={fill(t.restock.days, { n: days })} />
      </div>

      <Section
        title={t.restock.orderTitle}
        aside={
          order.length > 0 && (
            <Link href={`/gestion/admin/purchases?lines=${order.map((r) => `${r.id}:${r.suggest}`).join(",")}`} className="g-btn g-btn-sm">
              {t.restock.createPurchase}
            </Link>
          )
        }
      >
        {order.length ? (
          <div className="g-table-wrap">
            <table className="g-table">
              <thead>
                <tr>
                  <th>{t.common.product}</th>
                  <th className="num">{t.common.inStock}</th>
                  <th className="num">{t.restock.perDay}</th>
                  <th className="num">{t.restock.daysLeft}</th>
                  <th className="num">{t.common.reorderAt}</th>
                  <th className="num">{t.restock.suggest}</th>
                  <th className="num">{t.restock.cost}</th>
                </tr>
              </thead>
              <tbody>
                {order.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {r.name} <span className="g-muted">· {r.sku}</span>
                    </td>
                    <td className={`num ${r.in_stock <= r.reorder_level ? "g-neg" : ""}`}>
                      {qty(r.in_stock)} <span className="g-muted text-xs">{r.unit}</span>
                    </td>
                    <td className="num">{qty(Math.round(r.rate * 100) / 100)}</td>
                    <td className={`num ${r.daysLeft != null && r.daysLeft < cover ? "g-neg" : ""}`}>{r.daysLeft == null ? "—" : Math.floor(r.daysLeft)}</td>
                    <td className="num">{qty(r.reorder_level)}</td>
                    <td className="num font-medium">
                      {qty(r.suggest)} <span className="g-muted text-xs">{r.unit}</span>
                    </td>
                    <td className="num">{mad(r.suggest * r.unit_cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{t.restock.noneToOrder}</Empty>
        )}
        <p className="g-muted mt-3 text-xs">{t.restock.hint}</p>
      </Section>

      <Section title={t.restock.sleepingTitle}>
        {sleeping.length ? (
          <div className="g-table-wrap">
            <table className="g-table">
              <thead>
                <tr>
                  <th>{t.common.product}</th>
                  <th className="num">{t.common.inStock}</th>
                  <th>{t.restock.lastSale}</th>
                  <th className="num">{t.restock.value}</th>
                </tr>
              </thead>
              <tbody>
                {sleeping.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {r.name} <span className="g-muted">· {r.sku}</span>
                    </td>
                    <td className="num">
                      {qty(r.in_stock)} <span className="g-muted text-xs">{r.unit}</span>
                    </td>
                    <td>{r.last_sale ? dayLabel(r.last_sale, lang) : t.restock.never}</td>
                    <td className="num">{mad(r.in_stock * r.unit_cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{t.restock.noneSleeping}</Empty>
        )}
      </Section>
    </>
  );
}
