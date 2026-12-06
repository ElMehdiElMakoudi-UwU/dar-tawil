import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/gestion/auth";
import { longDayLabel, mad, parseMonth } from "@/lib/gestion/format";
import { getSales } from "@/lib/gestion/queries";
import { getLang, getT } from "@/lib/gestion/lang";
import { Empty, MonthNav, PageHeader, Stat } from "../../_components/ui";
import { OrdersTable } from "./orders-table";
import { SalesCalendar } from "./sales-calendar";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.sales };
}

export default async function SalesPage({ searchParams }: PageProps<"/gestion/sales">) {
  const user = await requireAdmin();
  const [lang, t] = await Promise.all([getLang(), getT()]);
  const params = await searchParams;
  const month = parseMonth(params.month);
  const rows = await getSales(month);
  // A day picked on the calendar narrows the figures and the table to it; the calendar keeps the month.
  const day = typeof params.day === "string" && params.day.startsWith(`${month}-`) && rows.some((r) => r.date === params.day) ? params.day : null;
  const shown = day ? rows.filter((r) => r.date === day) : rows;
  const isAdmin = user.role === "admin";

  const revenue = shown.reduce((s, r) => s + r.total, 0);
  // Less what came in on those sales already (deposits), counted once per sale.
  const unpaidSales = new Map<string, { total: number; received: number }>();
  for (const r of shown.filter((r) => !r.paid)) {
    const o = unpaidSales.get(r.order_no) ?? { total: 0, received: r.received };
    o.total += r.total;
    unpaidSales.set(r.order_no, o);
  }
  const unpaid = [...unpaidSales.values()].reduce((s, o) => s + Math.max(o.total - o.received, 0), 0);
  const profit = shown.reduce((s, r) => s + (r.profit ?? 0), 0);

  return (
    <>
      <PageHeader title={t.nav.sales}>
        <MonthNav month={month} path="/gestion/sales" />
        <Link href="/gestion/sales/new" className="g-btn">
          {t.common.newSaleBtn}
        </Link>
      </PageHeader>

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t.common.revenueMad} value={mad(revenue)} note={day ? <span className="inline-block first-letter:uppercase">{longDayLabel(day, lang)}</span> : undefined} />
        <Stat label={t.common.orders} value={new Set(shown.map((r) => r.order_no)).size} />
        <Stat label={t.sales.unpaidMad} value={mad(unpaid)} tone={unpaid > 0 ? "bad" : undefined} />
        {isAdmin && <Stat label={t.common.grossProfitMad} value={mad(profit)} tone={profit < 0 ? "bad" : "good"} />}
      </div>

      <SalesCalendar month={month} rows={rows} selected={day} />

      {day && (
        <div className="mb-3 flex justify-end">
          <Link href={`/gestion/sales?month=${month}`} className="g-btn g-btn-ghost g-btn-sm">
            {t.sales.wholeMonth}
          </Link>
        </div>
      )}

      {shown.length ? <OrdersTable rows={shown} isAdmin={isAdmin} byDay /> : <Empty>{t.sales.noSales}</Empty>}
    </>
  );
}
