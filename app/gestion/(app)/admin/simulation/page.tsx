import type { Metadata } from "next";
import { requireAdmin } from "@/lib/gestion/auth";
import { addDays } from "@/lib/gestion/bilan";
import { chargeTotals } from "@/lib/gestion/charges";
import { today } from "@/lib/gestion/format";
import { getT } from "@/lib/gestion/lang";
import { upcomingOccasions } from "@/lib/gestion/occasions";
import { getCharges, getDailyRevenue, getMarginProducts } from "@/lib/gestion/queries";
import { PageHeader } from "../../../_components/ui";
import { Simulator, type SimProduct } from "./simulator";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT()).nav.simulation };
}

/** The recent days whose sales set the pace an article sells at without a promo. */
const PACE_DAYS = 90;

/**
 * Promo simulator: pick an event and a discount, see what it costs and how
 * much more must be sold to pay for it. Prices, costs and the normal pace
 * come from the last 90 days of sales; last year's same window shows how much
 * the event lifted sales then.
 */
export default async function SimulationPage() {
  await requireAdmin();
  const now = today();
  const paceFrom = addDays(now, -PACE_DAYS);
  const [products, charges, daily, t] = await Promise.all([
    getMarginProducts(paceFrom, addDays(now, -1)),
    getCharges(),
    // Two years, so last year's event window always has its normal weeks before it.
    getDailyRevenue(addDays(now, -2 * 366), now),
    getT(),
  ]);

  // Sold articles at their real average price and cost (variants and discounts included); the rest at catalog.
  const items: SimProduct[] = products
    .map((p) => ({
      id: p.id,
      name: p.name,
      unit: p.unit,
      price: p.sold > 0 ? p.revenue / p.sold : p.price,
      cost: p.sold > 0 ? p.cogs / p.sold : p.unit_cost,
      perDay: Math.max(0, p.sold) / PACE_DAYS,
    }))
    .filter((p) => p.price > 0);

  return (
    <>
      <PageHeader title={t.nav.simulation} sub={t.sim.sub} />
      <Simulator products={items} occasions={upcomingOccasions(now)} variableRate={chargeTotals(charges).variableRate} daily={daily} today={now} paceDays={PACE_DAYS} />
    </>
  );
}
