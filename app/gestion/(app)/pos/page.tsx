import type { Metadata } from "next";
import { readDeals } from "@/lib/deals";
import { requireUser } from "@/lib/gestion/auth";
import { today } from "@/lib/gestion/format";
import { getCustomers, getDiscountsByCustomer, getLists, getProducts, getTillDay } from "@/lib/gestion/queries";
import { getT } from "@/lib/gestion/lang";
import { Empty } from "../../_components/ui";
import { Till } from "./till";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.till };
}

export default async function PosPage() {
  const user = await requireUser();
  const t = await getT();
  const [products, customers, lists, discounts, tillDay] = await Promise.all([
    getProducts({ activeOnly: true }), getCustomers(), getLists(), getDiscountsByCustomer(), getTillDay(),
  ]);
  // Counter sales are "Shop" when that channel exists; otherwise the first one.
  const channel = lists.channel.find((c) => /shop|boutique|store|magasin|متجر|محل/i.test(c)) ?? lists.channel[0] ?? "";
  // The till only takes cash or puts the sale on the customer's account. The cash
  // register report counts sales whose payment is "Cash", so use that entry's name.
  const cash = lists.payment.find((m) => /^cash$|esp[eè]ces?|نقد/i.test(m)) ?? "Cash";

  // No page header: on the tablet every pixel goes to the products and the basket.
  return products.length ? (
    <Till
      // Only what the till needs: no costs are sent to the browser.
      products={products.map(({ id, sku, name, category, price, in_stock, unit, alt_unit, alt_factor, alt_price, variants, deals }) => ({ id, sku, name, category, price, in_stock, unit, alt_unit, alt_factor, alt_price, variants, deals: readDeals(deals) }))}
      customers={customers.map((c) => ({ name: c.name, phone: c.phone, unpaid: Number(c.unpaid) || 0, discounts: discounts[c.id] }))}
      channel={channel}
      cashPayment={cash}
      today={today()}
      tillDay={tillDay}
      canBackdate={user.role === "admin"}
    />
  ) : (
    <Empty>
      {t.common.noProducts} {user.role === "admin" ? t.common.addProductsFirst : t.common.askAdmin}
    </Empty>
  );
}
