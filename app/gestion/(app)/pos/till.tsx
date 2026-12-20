"use client";

import { startTransition, useActionState, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { longDayLabel, mad, qty as fmtQty } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { dealTotal, formatDeals, type Deal } from "@/lib/deals";
import { addTillExpense, createSale, deleteTillExpense, quickCustomer, saveCount } from "../../actions";
import { ActionButton, ActionForm, Message, Submit } from "../../_components/forms";
import { useLang, useT } from "../../_components/i18n";
import { printOnRoll, ticketBytesUrl } from "@/lib/gestion/roll-printer";

type Product = {
  id: number; sku: string; name: string; category: string | null; price: number; in_stock: number; unit: string;
  alt_unit: string | null; alt_factor: number | null; alt_price: number | null;
  variants: Variant[];
  /** Quantity offers, set on the product page: applied as a line discount. */
  deals: Deal[];
};
/** weight: how much stock one piece uses, in the product's stock unit. */
type Variant = { label: string; price: number; weight: number };
/**
 * qty is typed text so weights like 0.35 can be keyed in; alt = sold in the product's second unit,
 * or, on a variant line, weighed in the stock unit instead of counted in pieces.
 * variant: the sub-product's label ("" = none). key tells lines apart: one product can sit in the
 * basket at 5 dh and at 7 dh.
 */
type Line = { key: string; productId: number; variant: string; qty: string; unitPrice: string; discount: string; alt: boolean };
const lineKey = (productId: number, variant = "") => `${productId}|${variant}`;
/** A number being keyed on the on-screen pad: a basket line's field, or the cash given (line ""). */
type Pad = { line: string; field: "qty" | "unitPrice" | "discount" | "tendered" | "rebate" };

/**
 * Which of a product's two units is the countable "piece": the smaller one.
 * Dates stocked in kg and sold by the date → the second unit (1 pc = 0.012 kg).
 * Chocolates stocked by the piece and also sold by weight → the stock unit (1 kg = 80 pc).
 */
const pieceIsAlt = (p: Product) => !!p.alt_unit && (p.alt_factor ?? 1) < 1;
/** A variant can also be weighed when stock is kept by weight, not by the piece. */
const variantWeighable = (p: Product) => !/^(u|pc|pcs|pi[eè]ces?)$/i.test(p.unit.trim());
type Receipt = { message: string; total: number; tendered: number | null; no?: string; customer?: string };
/** discounts: the customer's negotiated % per product id, put on the lines of a sale on their account. */
type Customer = { name: string; phone: string | null; unpaid: number; discounts?: Record<number, number> };
/** Cash, paid on the spot; or put on a customer's account, to be paid later. */
type Mode = "cash" | "account";

const num = (s: string) => Number(s.replace(",", ".")) || 0;

/** Discount % that brings n pieces at `unit` down to the best mix of offers; 6 decimals so totals land exactly. */
function dealPct(n: number, unit: number, deals: readonly Deal[]) {
  const list = Math.floor(n) * unit;
  return list ? Math.round((1 - dealTotal(Math.floor(n), unit, deals) / list) * 1e8) / 1e6 : 0;
}
// Filter keys, not labels: a real category could be called "All".
const ALL = "\u0000all";
const OTHER = "\u0000other";

/**
 * Counter till, laid out for a touch tablet: products fill the screen, the
 * basket sits in a full-height column with the total and the charge button
 * always in reach. A sale is either cash or put on a customer's account
 * (picked from the list or created on the spot). Tap a product to add it,
 * adjust the basket, charge. Saves through createSale (the only way to record a new sale), so
 * orders, stock and reports stay in one place.
 */
export function Till({
  products,
  customers,
  channel,
  cashPayment,
  today,
  tillDay,
  canBackdate = false,
}: {
  products: Product[];
  customers: Customer[];
  channel: string;
  /** The payment name the cash register report counts as cash. */
  cashPayment: string;
  today: string;
  /** Today's till expenses, and the float the day opened with. */
  tillDay: TillDay;
  /** Admins can record a sale on an earlier day, for sales that weren't keyed in on the day. */
  canBackdate?: boolean;
}) {
  const t = useT();
  const lang = useLang();
  const [state, run, pending] = useActionState(createSale, undefined);
  const [lines, setLines] = useState<Line[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState(ALL);
  const [mode, setMode] = useState<Mode>("cash");
  const [customer, setCustomer] = useState("");
  const [picking, setPicking] = useState(false);
  const [closing, setClosing] = useState(false);
  const [spending, setSpending] = useState(false);
  // Customers created here since the page loaded, until the server list catches up.
  const [added, setAdded] = useState<Customer[]>([]);
  const allCustomers = [...customers, ...added.filter((a) => !customers.some((c) => c.name === a.name))];
  const [tendered, setTendered] = useState("");
  /** Dirhams off the whole ticket, haggled by a walk-in customer. */
  const [rebate, setRebate] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const ticketRef = useRef<TicketHandle>(null);
  // Remembered on this tablet: print every ticket as soon as the sale is saved.
  const [autoPrint, setAutoPrint] = useState(false);
  useEffect(() => setAutoPrint(localStorage.getItem("dt_autoprint") === "1"), []);
  // Kept between sales, so a whole missed day can be keyed in one after another.
  const [saleDate, setSaleDate] = useState(today);
  const backdated = canBackdate && saleDate !== today;
  const charged = useRef<Omit<Receipt, "message"> | null>(null);
  // On a touch screen numbers go through the till's own keypad, so the system
  // keyboard never pops up over the basket. A hardware keyboard still types.
  const [touch, setTouch] = useState(false);
  useEffect(() => setTouch(matchMedia("(pointer: coarse)").matches), []);
  const [pad, setPad] = useState<Pad | null>(null);
  const padFor = (line: string, field: Pad["field"]) =>
    touch ? { inputMode: "none" as const, onFocus: () => setPad({ line, field }), onClick: () => setPad({ line, field }) } : {};
  const closePad = () => {
    setPad(null);
    (document.activeElement as HTMLElement | null)?.blur();
  };
  // Clearing the basket takes two taps: a stray touch must not wipe a sale.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(id);
  }, [armed]);

  const byId = new Map(products.map((p) => [p.id, p]));
  const picked = allCustomers.find((c) => c.name === customer);
  const categories = [ALL, ...new Set(products.map((p) => p.category ?? OTHER))];
  const categoryLabel = (c: string) => (c === ALL ? t.pos.all : c === OTHER ? t.pos.other : c);
  const q = search.trim().toLowerCase();
  const shown = products.filter(
    (p) =>
      (category === ALL || (p.category ?? OTHER) === category) &&
      (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)),
  );

  /**
   * Which offer a line counts toward: a product with offers, sold by the piece at its list price.
   * Products of one category with the same price and offers count together (every tablet flavour).
   */
  const dealGroup = (l: Line) => {
    const p = byId.get(l.productId);
    if (!p?.deals.length || l.variant || l.alt || num(l.unitPrice) !== p.price) return null;
    return `${p.category ?? ""}|${p.price}|${formatDeals(p.deals)}`;
  };
  const dealPcts = new Map<string, number>();
  for (const g of new Set(lines.map(dealGroup))) {
    if (!g) continue;
    const inGroup = lines.filter((l) => dealGroup(l) === g);
    const p = byId.get(inGroup[0].productId)!;
    dealPcts.set(g, dealPct(inGroup.reduce((s, l) => s + num(l.qty), 0), p.price, p.deals));
  }
  /** A discount typed by hand (or the customer's own) wins; an empty field takes the offer. */
  const discountOf = (l: Line) => (l.discount.trim() ? num(l.discount) : (dealPcts.get(dealGroup(l) ?? "") ?? 0));
  const lineTotal = (l: Line) => num(l.qty) * num(l.unitPrice) * (1 - discountOf(l) / 100);
  const subtotal = lines.reduce((s, l) => s + lineTotal(l), 0);
  /** How much of the product's stock a line uses, in its stock unit. */
  const stockUsed = (l: Line) => {
    const p = byId.get(l.productId);
    const factor = l.variant
      ? l.alt ? 1 : p?.variants.find((v) => v.label === l.variant)?.weight
      : l.alt ? p?.alt_factor : 1;
    return num(l.qty) * (factor ?? 1);
  };
  const unitOf = (l: Line, p: Product) => (l.variant ? (l.alt ? p.unit : "pc") : l.alt ? p.alt_unit! : p.unit);
  const isCash = mode === "cash";
  // Walk-ins only: a customer on account has their own negotiated discounts.
  const rebateAmt = isCash ? num(rebate) : 0;
  const total = subtotal - rebateAmt;
  const given = num(tendered);
  // Quick amounts for the cash given: the next round notes above the total.
  const notes = [...new Set([10, 50, 100, 200].map((n) => Math.ceil((total + 0.001) / n) * n))].filter((n) => n > total).slice(0, 3);
  const change = given - total;

  // A successful charge empties the basket and shows the receipt; an error
  // leaves everything in place so nothing has to be keyed in again.
  useEffect(() => {
    if (state?.ok && charged.current) {
      setReceipt({ message: state.ok, ...charged.current, no: state.ref });
      setLines([]);
      setOpen(null);
      setCustomer("");
      setTendered("");
      setRebate("");
      setMode("cash");
      setPad(null);
      charged.current = null;
    }
  }, [state]);

  // A tap adds one piece (a single date, a single chocolate); the basket line
  // can be switched to weight. A product with variants is added one variant
  // at a time, each on its own line at its own price.
  function add(p: Product, v?: Variant) {
    setReceipt(null);
    setPad(null);
    const key = lineKey(p.id, v?.label);
    setLines((ls) => {
      const found = ls.find((l) => l.key === key);
      // A line being weighed is left alone: another tap must not add a whole kilo.
      if (found && (v ? found.alt : p.alt_unit && found.alt !== pieceIsAlt(p))) return ls;
      if (found) return ls.map((l) => (l === found ? { ...l, qty: String(num(l.qty) + 1) } : l));
      const alt = !v && pieceIsAlt(p);
      const price = v ? v.price : alt ? p.alt_price : p.price;
      const d = mode === "account" ? picked?.discounts?.[p.id] : undefined;
      return [...ls, { key, productId: p.id, variant: v?.label ?? "", qty: "1", unitPrice: String(price), discount: d ? String(d) : "", alt }];
    });
  }
  /** Search's Enter: a product with variants needs a tap on the right price. */
  const quickAdd = (p: Product) => (p.variants.length ? p.variants.length === 1 && add(p, p.variants[0]) : add(p));

  /** Swaps one customer's discounts for another's (either may be none); a discount changed by hand is left alone. */
  const switchDiscounts = (from?: Customer, to?: Customer) =>
    setLines((ls) =>
      ls.map((l) => {
        const now = to?.discounts?.[l.productId];
        if (now) return { ...l, discount: String(now) };
        const was = from?.discounts?.[l.productId];
        return was && num(l.discount) === was ? { ...l, discount: "" } : l;
      }),
    );

  const update = (key: string, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = (key: string) => setLines((ls) => ls.filter((l) => l.key !== key));
  /** The price a line starts at, to tell when it was changed by hand. */
  const listPrice = (l: Line, p: Product) =>
    l.variant ? (l.alt ? p.price : p.variants.find((v) => v.label === l.variant)?.price) : l.alt ? p.alt_price : p.price;
  const lineLabel = (l: Line, p: Product) => (l.variant ? `${p.name} · ${l.variant}` : p.name);

  function charge() {
    if (!lines.length || pending) return;
    // Server-side validation also catches this; checking here keeps the typed basket.
    if (lines.some((l) => !(num(l.qty) > 0))) {
      const bad = lines.find((l) => !(num(l.qty) > 0))!.key;
      setOpen(bad);
      if (touch) setPad({ line: bad, field: "qty" });
      return;
    }
    const fd = new FormData();
    fd.set("date", canBackdate && saleDate ? saleDate : today);
    fd.set("channel", channel);
    if (!isCash && !customer) {
      setPicking(true);
      return;
    }
    // On account: unpaid, no payment yet; it is recorded when the customer settles.
    fd.set("payment", isCash ? cashPayment : "");
    fd.set("customer", isCash ? "" : customer);
    if (isCash) fd.set("paid", "on");
    if (rebateAmt > 0) fd.set("rebate", String(rebateAmt));
    fd.set(
      "lines",
      JSON.stringify(
        lines.map((l) => ({
          productId: l.productId, variant: l.variant || null, qty: num(l.qty), unitPrice: num(l.unitPrice), discount: discountOf(l), alt: l.alt,
        })),
      ),
    );
    charged.current = { total, tendered: isCash && given > 0 ? given : null, customer: isCash ? undefined : customer };
    startTransition(() => run(fd));
  }

  return (
    <div className="g-till">
      {/* ── products ─────────────────────────────────── */}
      <section aria-label={t.pos.products} className="g-till-products">
        <div className="g-till-filters">
          <input
            className="g-input g-till-search"
            type="search"
            placeholder={t.pos.search}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && shown[0]) {
                e.preventDefault();
                quickAdd(shown[0]);
                setSearch("");
              }
            }}
          />
          {categories.length > 2 && (
            <div className="g-till-cats" role="group" aria-label={t.common.category}>
              {categories.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`g-btn ${c === category ? "" : "g-btn-ghost"}`}
                  aria-pressed={c === category}
                  onClick={() => setCategory(c)}
                >
                  {categoryLabel(c)}
                </button>
              ))}
            </div>
          )}
        </div>
        {shown.length ? (
          <div className="g-till-grid">
            {shown.map((p) => {
              const own = lines.filter((l) => l.productId === p.id);
              const inCart = own.reduce((s, l) => s + num(l.qty), 0);
              const left = p.in_stock - own.reduce((s, l) => s + stockUsed(l), 0);
              const leftText = (
                <span className={`text-xs tabular-nums ${left <= 0 ? "text-[var(--g-bad)]" : "g-muted"}`}>
                  {fill(t.pos.left, { qty: fmtQty(left) + (p.unit !== "U" ? ` ${p.unit}` : "") })}
                </span>
              );
              if (p.variants.length) {
                // One button per price: a single tap adds the right one.
                return (
                  <div
                    key={p.id}
                    role="group"
                    aria-label={fill(t.pos.pickVariant, { name: p.name })}
                    className="g-tile cursor-default hover:bg-[var(--color-noir)] active:transform-none"
                    data-selected={inCart > 0 || undefined}
                  >
                    {inCart > 0 && <span className="g-tile-count">{fmtQty(inCart)}</span>}
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="line-clamp-2 font-medium leading-snug">{p.name}</span>
                      {leftText}
                    </span>
                    <span className="mt-auto flex flex-wrap gap-1.5 pt-2">
                      {p.variants.map((v) => {
                        const n = num(lines.find((l) => l.key === lineKey(p.id, v.label))?.qty ?? "0");
                        return (
                          <button
                            key={v.label}
                            type="button"
                            className={`g-btn flex-1 flex-col px-2 leading-tight ${n > 0 ? "" : "g-btn-ghost"}`}
                            onClick={() => add(p, v)}
                          >
                            <span className="text-xs">{v.label}{n > 0 && ` ×${fmtQty(n)}`}</span>
                            <span className="tabular-nums font-medium" dir="ltr">{mad(v.price)}</span>
                          </button>
                        );
                      })}
                    </span>
                  </div>
                );
              }
              return (
                <button key={p.id} type="button" className="g-tile" onClick={() => add(p)} data-selected={inCart > 0 || undefined}>
                  {inCart > 0 && <span className="g-tile-count">{fmtQty(inCart)}</span>}
                  <span className="line-clamp-2 font-medium leading-snug">{p.name}</span>
                  <span className="g-muted text-xs">{p.sku}</span>
                  <span className="mt-auto flex items-baseline justify-between gap-2 pt-2">
                    <span className="text-base tabular-nums font-medium" dir="ltr">
                      {mad(pieceIsAlt(p) ? p.alt_price : p.price)}
                      {p.alt_unit && <span className="g-muted text-xs"> /{pieceIsAlt(p) ? p.alt_unit : p.unit}</span>}
                    </span>
                    {leftText}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="g-panel g-muted text-sm">{fill(t.pos.noMatch, { q: search })}</p>
        )}
      </section>

      {/* ── basket ───────────────────────────────────── */}
      <section aria-label={t.pos.basket} className="g-till-basket">
        <div className="g-till-basket-head">
          <h2 className="text-lg">{t.pos.basket}</h2>
          <button type="button" className="g-btn g-btn-ghost g-btn-sm ms-auto" onClick={() => setSpending(true)}>
            {t.cash.tillExpense}
          </button>
          <button type="button" className="g-btn g-btn-ghost g-btn-sm" onClick={() => setClosing(true)}>
            {t.cash.closeTill}
          </button>
          {lines.length > 0 && (
            <button
              type="button"
              className={`g-btn g-btn-sm ${armed ? "bg-[var(--g-bad)] text-white hover:bg-[var(--g-bad)]" : "g-btn-ghost text-[var(--g-bad)]"}`}
              onClick={() => (armed ? (setLines([]), setRebate(""), setOpen(null), setPad(null), setArmed(false)) : setArmed(true))}
            >
              {armed ? t.pos.sureClear : t.pos.clear}
            </button>
          )}
        </div>

        {canBackdate && (
          <div className="g-till-pad space-y-1 pt-0">
            <label className="flex items-center gap-2">
              <span className="g-muted shrink-0 text-xs">{t.pos.saleDate}</span>
              <input
                className="g-input py-1"
                type="date"
                max={today}
                value={saleDate}
                onChange={(e) => setSaleDate(e.target.value || today)}
              />
            </label>
            {backdated && (
              <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-[var(--g-bad)]" role="status">
                <span>{fill(t.pos.backdated, { date: longDayLabel(saleDate, lang) })}</span>
                <button type="button" className="underline" onClick={() => setSaleDate(today)}>
                  {t.pos.backToToday}
                </button>
              </p>
            )}
          </div>
        )}

        <div className="g-till-lines">
          {receipt && !lines.length ? (
            <div className="space-y-3 py-3" role="status">
              <div className="g-panel space-y-1 p-3 text-center">
                <p className="text-sm font-medium text-[var(--g-good)]">{receipt.message}</p>
                <p className="text-2xl tabular-nums">
                  {mad(receipt.total)} {t.cur}
                </p>
                {receipt.customer && (
                  <p className="g-muted text-sm">
                    {t.pos.onAccount} · <span className="font-medium text-[var(--color-ivoire)]">{receipt.customer}</span>
                  </p>
                )}
                {receipt.tendered != null && (
                  <p>
                    <span className="g-muted text-sm">{fill(t.pos.received, { amount: mad(receipt.tendered) })} · {t.pos.change} </span>
                    <span className="text-2xl font-medium tabular-nums">{mad(receipt.tendered - receipt.total)}</span>
                  </p>
                )}
              </div>
              {receipt.no && (
                <TicketPreview
                  key={receipt.no}
                  ref={ticketRef}
                  no={receipt.no}
                  given={receipt.tendered}
                  printOnLoad={autoPrint}
                  label={t.pos.ticket}
                />
              )}
            </div>
          ) : !lines.length ? (
            <p className="g-muted py-10 text-center text-sm">{t.pos.tapToStart}</p>
          ) : (
            <ul className="divide-y divide-[var(--g-line)]">
              {lines.map((l) => {
                const p = byId.get(l.productId)!;
                const editing = open === l.key;
                const changed = num(l.unitPrice) !== listPrice(l, p) || num(l.discount) > 0;
                const name = lineLabel(l, p);
                // Product-wide: two variants of one product draw on the same shelf.
                const used = lines.filter((x) => x.productId === l.productId).reduce((s, x) => s + stockUsed(x), 0);
                return (
                  <li key={l.key} className="py-3">
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        className="min-w-0 flex-1 py-2 text-start"
                        aria-expanded={editing}
                        onClick={() => setOpen(editing ? null : l.key)}
                      >
                        <span className="block truncate font-medium">{name}</span>
                        <span className="g-muted block text-xs">
                          <span dir="ltr">
                            {mad(num(l.unitPrice))}
                            {unitOf(l, p) !== "U" && ` /${unitOf(l, p)}`}
                          </span>
                          {discountOf(l) > 0 && ` −${fmtQty(discountOf(l))}%`} ·{" "}
                          <span className="underline decoration-dotted">{editing ? t.pos.done : changed ? t.pos.edited : t.pos.editPrice}</span>
                        </span>
                      </button>
                      <span className="shrink-0 pt-1 tabular-nums font-medium">{mad(lineTotal(l))}</span>
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        type="button"
                        className="g-btn g-btn-ghost g-till-step"
                        aria-label={fill(t.pos.oneLess, { name })}
                        onClick={() => (num(l.qty) > 1 ? update(l.key, { qty: String(num(l.qty) - 1) }) : remove(l.key))}
                      >
                        −
                      </button>
                      <input
                        className="g-input w-16 px-1 text-center tabular-nums"
                        inputMode="decimal"
                        aria-label={fill(t.pos.qtyOf, { name })}
                        value={l.qty}
                        onChange={(e) => update(l.key, { qty: e.target.value })}
                        {...padFor(l.key, "qty")}
                      />
                      <button
                        type="button"
                        className="g-btn g-btn-ghost g-till-step"
                        aria-label={fill(t.pos.oneMore, { name })}
                        onClick={() => update(l.key, { qty: String(num(l.qty) + 1) })}
                      >
                        +
                      </button>
                      {(l.variant ? variantWeighable(p) : !!p.alt_unit) ? (
                        <div className="flex" role="group" aria-label={t.common.soldBy}>
                          {/* A variant: weighed (alt) or by the piece; otherwise stock unit or second unit. */}
                          {(l.variant ? [true, false] : [false, true]).map((alt) => (
                            <button
                              key={String(alt)}
                              type="button"
                              className={`g-btn px-2.5 ${l.alt === alt ? "" : "g-btn-ghost"}`}
                              aria-pressed={l.alt === alt}
                              onClick={() => {
                                if (l.alt === alt) return;
                                // Switching to weight clears the qty so it gets keyed in, not left at "2 kg".
                                const patch = l.variant
                                  ? {
                                      alt,
                                      qty: alt ? "" : "1",
                                      unitPrice: String(alt ? p.price : p.variants.find((v) => v.label === l.variant)?.price ?? p.price),
                                    }
                                  : {
                                      alt,
                                      qty: alt === pieceIsAlt(p) ? "1" : "",
                                      unitPrice: String(alt ? p.alt_price : p.price),
                                    };
                                update(l.key, patch);
                                if (touch && !patch.qty) setPad({ line: l.key, field: "qty" });
                              }}
                            >
                              {l.variant ? (alt ? p.unit : "pc") : alt ? p.alt_unit : p.unit}
                            </button>
                          ))}
                        </div>
                      ) : (
                        unitOf(l, p) !== "U" && <span className="g-muted text-xs">{unitOf(l, p)}</span>
                      )}
                      <button
                        type="button"
                        className="g-btn g-btn-ghost g-till-step ms-auto text-[var(--g-bad)]"
                        aria-label={`${t.common.remove} ${name}`}
                        title={t.common.remove}
                        onClick={() => remove(l.key)}
                      >
                        ×
                      </button>
                    </div>
                    {editing && (
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <label className="block">
                          <span className="g-label">{t.common.priceMad}</span>
                          <input
                            className="g-input"
                            inputMode="decimal"
                            value={l.unitPrice}
                            onChange={(e) => update(l.key, { unitPrice: e.target.value })}
                            {...padFor(l.key, "unitPrice")}
                          />
                        </label>
                        <label className="block">
                          <span className="g-label">{t.common.discountPct}</span>
                          <input
                            className="g-input"
                            inputMode="decimal"
                            placeholder="0"
                            value={l.discount}
                            onChange={(e) => update(l.key, { discount: e.target.value })}
                            {...padFor(l.key, "discount")}
                          />
                        </label>
                      </div>
                    )}
                    {pad?.line === l.key && pad.field !== "tendered" && pad.field !== "rebate" && (pad.field === "qty" || editing) && (
                      <Keypad
                        key={pad.field}
                        value={l[pad.field]}
                        onChange={(v) => update(l.key, { [pad.field]: v })}
                        onDone={closePad}
                      />
                    )}
                    {used > p.in_stock && (
                      <p className="mt-1 text-xs text-[var(--g-bad)]">
                        {fill(t.common.onlyInStock, { qty: fmtQty(p.in_stock), unit: p.unit })}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {receipt && !lines.length && (
          <div className="g-till-foot">
            {receipt.no && (
              <button type="button" className="g-btn g-btn-ghost g-till-big" onClick={() => ticketRef.current?.print(true)}>
                🖨 {t.sale.printReceipt}
              </button>
            )}
            <button type="button" className="g-btn g-till-charge" onClick={() => setReceipt(null)}>
              {t.pos.nextCustomer}
            </button>
            <label className="flex min-h-12 items-center gap-3 text-sm">
              <input
                type="checkbox"
                className="size-6 accent-[var(--color-accent)]"
                checked={autoPrint}
                onChange={(e) => {
                  setAutoPrint(e.target.checked);
                  localStorage.setItem("dt_autoprint", e.target.checked ? "1" : "0");
                }}
              />
              {t.pos.autoPrint}
            </label>
          </div>
        )}

        {lines.length > 0 && (
          <div className="g-till-foot">
            <div className="flex items-baseline justify-between">
              <span className="g-muted text-sm">{fill(t.pos.productCount, { n: lines.length })}</span>
              <span className="text-3xl tabular-nums">
                {mad(total)} <span className="text-sm">{t.cur}</span>
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2" role="group" aria-label={t.common.payment}>
              {(["cash", "account"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`g-btn g-till-big ${m === mode ? "" : "g-btn-ghost"}`}
                  aria-pressed={m === mode}
                  onClick={() => {
                    if (m === mode) return;
                    setMode(m);
                    // The customer's discounts only go with a sale on their account.
                    if (m === "cash") switchDiscounts(picked, undefined);
                    else if (customer) switchDiscounts(undefined, picked);
                    else setPicking(true);
                  }}
                >
                  {m === "cash" ? t.pos.cash : t.pos.onAccount}
                </button>
              ))}
            </div>

            {isCash ? (
              <div className="space-y-2">
                <label className="flex items-center justify-between gap-2 text-sm">
                  <span className="g-muted">
                    {t.pos.rebate}
                    {rebateAmt > 0 && ` · ${t.pos.subtotal} ${mad(subtotal)}`}
                  </span>
                  <input
                    className="g-input w-28 text-end tabular-nums"
                    inputMode="decimal"
                    placeholder="0"
                    value={rebate}
                    onChange={(e) => setRebate(e.target.value)}
                    {...padFor("", "rebate")}
                  />
                </label>
                {pad?.field === "rebate" && <Keypad value={rebate} onChange={setRebate} onDone={closePad} />}
                <div className="flex items-center gap-2">
                  <input
                    className="g-input min-w-0 flex-1 text-lg tabular-nums"
                    inputMode="decimal"
                    aria-label={t.pos.cashReceived}
                    placeholder={t.pos.cashReceived}
                    value={tendered}
                    onChange={(e) => setTendered(e.target.value)}
                    {...padFor("", "tendered")}
                  />
                  <p className="min-w-[7rem] text-end text-sm" aria-live="polite">
                    {given > 0 && (
                      <>
                        <span className="g-muted block text-xs">{change < 0 ? t.pos.short : t.pos.change}</span>
                        <span className={`text-xl font-medium tabular-nums ${change < 0 ? "text-[var(--g-bad)]" : ""}`}>
                          {mad(Math.abs(change))}
                        </span>
                      </>
                    )}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button type="button" className="g-btn g-btn-ghost flex-1" onClick={() => setTendered(String(Math.round(total * 100) / 100))}>
                    {t.pos.exact}
                  </button>
                  {notes.map((n) => (
                    <button key={n} type="button" className="g-btn g-btn-ghost flex-1 tabular-nums" onClick={() => setTendered(String(n))}>
                      {n}
                    </button>
                  ))}
                </div>
                {pad?.field === "tendered" && <Keypad value={tendered} onChange={setTendered} onDone={closePad} />}
              </div>
            ) : (
              <button type="button" className="g-till-customer" onClick={() => setPicking(true)}>
                {customer ? (
                  <>
                    <span className="min-w-0 text-start">
                      <span className="block truncate font-medium">{customer}</span>
                      <span className="g-muted block text-xs">
                        {picked?.phone}
                        {picked?.phone && picked.unpaid > 0 && " · "}
                        {picked && picked.unpaid > 0 && fill(t.pos.owes, { amount: `${mad(picked.unpaid)} ${t.cur}` })}
                      </span>
                    </span>
                    <span className="g-btn g-btn-ghost g-btn-sm shrink-0">{t.pos.changeCustomer}</span>
                  </>
                ) : (
                  <span className="w-full text-center font-medium text-[var(--g-bad)]">{t.pos.pickCustomer}</span>
                )}
              </button>
            )}

            <button type="button" className="g-btn g-till-charge" disabled={pending} onClick={charge}>
              {pending ? t.common.saving : fill(t.pos.charge, { amount: mad(total) })}
            </button>
            {state?.error && (
              <p key={state.at} role="alert" className="text-sm text-[var(--g-bad)]">
                {state.error}
              </p>
            )}
          </div>
        )}
      </section>

      {closing && <CloseTill day={backdated ? saleDate : today} floatDefault={tillDay.opening} onClose={() => setClosing(false)} />}
      {spending && <TillExpenses expenses={tillDay.expenses} onClose={() => setSpending(false)} />}

      {picking && (
        <CustomerPicker
          customers={allCustomers}
          current={customer}
          onPick={(c) => {
            if (!allCustomers.some((x) => x.name === c.name)) setAdded((a) => [...a, c]);
            switchDiscounts(mode === "account" ? picked : undefined, c);
            setCustomer(c.name);
            setMode("account");
            setPicking(false);
          }}
          onClose={() => {
            setPicking(false);
            // Backing out without a customer: the sale can only be cash then.
            if (!customer) setMode("cash");
          }}
        />
      )}
    </div>
  );
}

type TillDay = { opening: number; expenses: { id: number; amount: number; description: string; by: string | null }[] };

/** Cash paid out of the till today: logged here so the close expects less in the drawer. */
function TillExpenses({ expenses, onClose }: { expenses: TillDay["expenses"]; onClose: () => void }) {
  const t = useT();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="g-sheet-wrap" onMouseDown={onClose}>
      <div className="g-sheet" role="dialog" aria-modal aria-label={t.cash.tillExpense} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg">{t.cash.tillExpense}</h2>
          <button type="button" className="g-btn g-btn-ghost g-till-step" onClick={onClose} aria-label={t.nav.close}>
            ×
          </button>
        </div>
        <ActionForm action={addTillExpense} className="space-y-3">
          <label className="block">
            <span className="g-label">{t.common.amountMad}</span>
            <input className="g-input" name="amount" inputMode="decimal" required autoFocus />
          </label>
          <label className="block">
            <span className="g-label">{t.cash.tillExpenseWhat}</span>
            <input className="g-input" name="description" required />
          </label>
          <p className="g-muted text-xs">{t.cash.tillExpenseHint}</p>
          <Submit>{t.cash.addTillExpense}</Submit>
        </ActionForm>
        <h3 className="mt-2 text-sm font-medium">{t.cash.tillExpensesToday}</h3>
        {expenses.length ? (
          <ul className="space-y-1 text-sm">
            {expenses.map((e) => (
              <li key={e.id} className="flex items-center gap-3">
                <span className="flex-1">
                  {e.description}
                  {e.by && <span className="g-muted text-xs"> · {e.by}</span>}
                </span>
                <span className="tabular-nums">{mad(e.amount)}</span>
                <ActionButton action={deleteTillExpense} fields={{ id: e.id }} confirm={t.cash.confirmDeleteTillExpense} className="g-link-danger">
                  {t.common.delete}
                </ActionButton>
              </li>
            ))}
          </ul>
        ) : (
          <p className="g-muted text-sm">{t.cash.noTillExpense}</p>
        )}
      </div>
    </div>
  );
}

/** End-of-day cash count, asked to be confirmed before it is saved (saveCount). */
function CloseTill({ day, floatDefault, onClose }: { day: string; floatDefault: number; onClose: () => void }) {
  const t = useT();
  const lang = useLang();
  const [state, run, pending] = useActionState(saveCount, undefined);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="g-sheet-wrap" onMouseDown={onClose}>
      <div className="g-sheet" role="dialog" aria-modal aria-label={t.cash.closeTill} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg">{t.cash.closeTill}</h2>
          <button type="button" className="g-btn g-btn-ghost g-till-step" onClick={onClose} aria-label={t.nav.close}>
            ×
          </button>
        </div>
        <p className="g-muted text-sm">{longDayLabel(day, lang)}</p>
        {state?.ok ? (
          <>
            <Message state={state} />
            <button type="button" className="g-btn w-full" onClick={onClose}>
              {t.nav.close}
            </button>
          </>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              const amount = mad(num(String(fd.get("counted") ?? "")));
              const float = mad(num(String(fd.get("float_left") ?? "")));
              if (!window.confirm(fill(t.cash.confirmClose, { date: longDayLabel(day, lang), amount, float }))) return;
              startTransition(() => run(fd));
            }}
          >
            <input type="hidden" name="date" value={day} />
            <label className="block">
              <span className="g-label">{t.cash.countedLabel}</span>
              <input className="g-input" name="counted" inputMode="decimal" required autoFocus />
            </label>
            <label className="block">
              <span className="g-label">{t.cash.floatLeftLabel}</span>
              <input className="g-input" name="float_left" inputMode="decimal" required defaultValue={floatDefault || ""} />
            </label>
            <label className="block">
              <span className="g-label">{t.common.notes}</span>
              <input className="g-input" name="notes" />
            </label>
            <p className="g-muted text-xs">{t.cash.countHint}</p>
            <button type="submit" className="g-btn w-full" disabled={pending}>
              {pending ? t.common.saving : t.cash.saveCount}
            </button>
            <Message state={state} />
          </form>
        )}
      </div>
    </div>
  );
}

/**
 * Big-key number pad for the touch till. The first key replaces what was there
 * (tap a qty of 1, press 3 → 3, not 13); after that keys append.
 */
function Keypad({ value, onChange, onDone }: { value: string; onChange: (v: string) => void; onDone: () => void }) {
  const t = useT();
  const [fresh, setFresh] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const press = (k: string) => {
    const v = fresh ? "" : value;
    setFresh(false);
    if (k === "⌫") onChange(v.slice(0, -1));
    else if (k !== "." || !/[.,]/.test(v)) onChange(v === "" && k === "." ? "0." : v + k);
  };
  return (
    // Keeps focus on the field being keyed, so a hardware keyboard still works alongside.
    <div ref={box} className="g-keypad" dir="ltr" onMouseDown={(e) => e.preventDefault()}>
      {["7", "8", "9", "4", "5", "6", "1", "2", "3", ".", "0", "⌫"].map((k) => (
        <button key={k} type="button" className="g-btn g-btn-ghost" aria-label={k === "⌫" ? t.pos.erase : undefined} onClick={() => press(k)}>
          {k}
        </button>
      ))}
      <button type="button" className="g-btn g-keypad-done" onClick={onDone}>
        {t.pos.done}
      </button>
    </div>
  );
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Full-screen-ish sheet to pick the customer a sale goes on the account of:
 * a search over name and phone, big rows to tap, and a short form to create
 * one on the spot (name, phone) without leaving the till.
 */
function CustomerPicker({
  customers,
  current,
  onPick,
  onClose,
}: {
  customers: Customer[];
  current: string;
  onPick: (c: Customer) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(customers.length === 0);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [state, run, pending] = useActionState(quickCustomer, undefined);
  const sent = useRef<Customer | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (state?.ok && state.ref && sent.current) {
      const existing = customers.find((c) => c.name === state.ref);
      onPick(existing ?? { ...sent.current, name: state.ref });
      sent.current = null;
    }
    // onPick/customers change every render; only a new answer matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const f = fold(q.trim());
  const digits = q.replace(/\D/g, "");
  const shown = customers
    .filter((c) => !f || fold(c.name).includes(f) || (digits.length > 1 && (c.phone ?? "").replace(/\D/g, "").includes(digits)))
    .slice(0, 60);

  function create() {
    if (!name.trim() || pending) return;
    sent.current = { name: name.trim(), phone: phone.trim() || null, unpaid: 0 };
    const fd = new FormData();
    fd.set("name", name);
    fd.set("phone", phone);
    startTransition(() => run(fd));
  }

  return (
    <div className="g-sheet-wrap" onMouseDown={onClose}>
      <div
        className="g-sheet"
        role="dialog"
        aria-modal
        aria-label={creating ? t.pos.newCustomer : t.pos.pickCustomer}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg">{creating ? t.pos.newCustomer : t.pos.pickCustomer}</h2>
          <button type="button" className="g-btn g-btn-ghost g-till-step" onClick={onClose} aria-label={t.nav.close}>
            ×
          </button>
        </div>

        {creating ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              create();
            }}
          >
            <label className="block">
              <span className="g-label">{t.common.name}</span>
              <input className="g-input text-lg" autoFocus required autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="block">
              <span className="g-label">{t.common.phone}</span>
              <input className="g-input text-lg" type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
            {state?.error && (
              <p key={state.at} role="alert" className="text-sm text-[var(--g-bad)]">
                {state.error}
              </p>
            )}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button type="button" className="g-btn g-btn-ghost g-till-big" onClick={() => (customers.length ? setCreating(false) : onClose())}>
                {t.pos.cancel}
              </button>
              <button type="submit" className="g-btn g-till-big" disabled={pending || !name.trim()}>
                {pending ? t.common.saving : t.pos.createCustomer}
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex gap-2">
              <input
                className="g-input min-w-0 flex-1"
                type="search"
                placeholder={t.pos.findCustomer}
                autoComplete="off"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <button
                type="button"
                className="g-btn shrink-0"
                onClick={() => {
                  // What was typed is most likely the new customer's name (or phone).
                  if (/\d{4,}/.test(q)) setPhone(q.trim());
                  else setName(q.trim());
                  setCreating(true);
                }}
              >
                + {t.pos.newCustomer}
              </button>
            </div>
            <ul className="g-sheet-list">
              {shown.map((c) => (
                <li key={c.name}>
                  <button type="button" className="g-sheet-row" data-current={c.name === current || undefined} onClick={() => onPick(c)}>
                    <span className="min-w-0 flex-1 text-start">
                      <span className="block truncate font-medium">{c.name}</span>
                      {c.phone && <span className="g-muted block text-xs" dir="ltr">{c.phone}</span>}
                    </span>
                    {c.unpaid > 0 && (
                      <span className="shrink-0 text-xs tabular-nums text-[var(--g-bad)]">
                        {fill(t.pos.owes, { amount: `${mad(c.unpaid)} ${t.cur}` })}
                      </span>
                    )}
                  </button>
                </li>
              ))}
              {!shown.length && <li className="g-muted py-6 text-center text-sm">{t.pos.noCustomer}</li>}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

type TicketHandle = { print: (ask?: boolean) => void };

/**
 * The real ticket, as it will print, shown in the basket column. It is the
 * print page itself in a frame, so printing it from here keeps the till on
 * screen: no new tab to close on the tablet.
 */
function TicketPreview({
  no,
  given,
  printOnLoad,
  label,
  ref,
}: {
  no: string;
  given: number | null;
  printOnLoad: boolean;
  label: string;
  ref: Ref<TicketHandle>;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(360);
  const ready = useRef<Promise<void> | null>(null);
  const loaded = useRef<() => void>(() => {});
  if (!ready.current) ready.current = new Promise((r) => (loaded.current = r));

  const print = async (ask = false) => {
    if (await printOnRoll(ticketBytesUrl(no, given), ask)) return;
    return ready.current!.then(async () => {
      const win = frame.current?.contentWindow;
      if (!win) return;
      await win.document.fonts.ready;
      win.focus();
      win.print();
    });
  };
  useImperativeHandle(ref, () => ({ print }));

  const src = `/gestion/print/receipt/${encodeURIComponent(no)}?embed=1${given != null ? `&given=${given}` : ""}`;
  return (
    <div className="g-ticket">
      <iframe
        ref={frame}
        src={src}
        title={label}
        style={{ height }}
        onLoad={() => {
          const doc = frame.current?.contentDocument;
          const sheet = doc?.querySelector<HTMLElement>(".p-sheet");
          if (sheet) {
            const fit = () => setHeight(Math.ceil(sheet.getBoundingClientRect().height) + 2);
            fit();
            doc!.fonts.ready.then(fit);
          }
          loaded.current();
          if (printOnLoad) print();
        }}
      />
    </div>
  );
}
