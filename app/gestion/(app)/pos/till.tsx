"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { longDayLabel, mad, qty as fmtQty } from "@/lib/gestion/format";
import { fill } from "@/lib/gestion/i18n";
import { createSale } from "../../actions";
import { useLang, useT } from "../../_components/i18n";

type Product = {
  id: number; sku: string; name: string; category: string | null; price: number; in_stock: number; unit: string;
  alt_unit: string | null; alt_factor: number | null; alt_price: number | null;
  variants: Variant[];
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

/**
 * Which of a product's two units is the countable "piece": the smaller one.
 * Dates stocked in kg and sold by the date → the second unit (1 pc = 0.012 kg).
 * Chocolates stocked by the piece and also sold by weight → the stock unit (1 kg = 80 pc).
 */
const pieceIsAlt = (p: Product) => !!p.alt_unit && (p.alt_factor ?? 1) < 1;
/** A variant can also be weighed when stock is kept by weight, not by the piece. */
const variantWeighable = (p: Product) => !/^(u|pc|pcs|pi[eè]ces?)$/i.test(p.unit.trim());
type Receipt = { message: string; total: number; tendered: number | null; no?: string };

const num = (s: string) => Number(s.replace(",", ".")) || 0;
// Filter keys, not labels: a real category could be called "All".
const ALL = "\u0000all";
const OTHER = "\u0000other";

/**
 * Counter till: tap a product to add it, adjust the basket, pick how it was
 * paid, charge. Saves through createSale (the only way to record a new sale), so
 * orders, stock and reports stay in one place.
 */
export function Till({
  products,
  customers,
  channel,
  payments,
  today,
  canBackdate = false,
}: {
  products: Product[];
  customers: string[];
  channel: string;
  payments: string[];
  today: string;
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
  const [payment, setPayment] = useState(payments[0] ?? "");
  const [customer, setCustomer] = useState("");
  const [paid, setPaid] = useState(true);
  const [tendered, setTendered] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  // Kept between sales, so a whole missed day can be keyed in one after another.
  const [saleDate, setSaleDate] = useState(today);
  const backdated = canBackdate && saleDate !== today;
  const charged = useRef<Omit<Receipt, "message"> | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const byId = new Map(products.map((p) => [p.id, p]));
  const categories = [ALL, ...new Set(products.map((p) => p.category ?? OTHER))];
  const categoryLabel = (c: string) => (c === ALL ? t.pos.all : c === OTHER ? t.pos.other : c);
  const q = search.trim().toLowerCase();
  const shown = products.filter(
    (p) =>
      (category === ALL || (p.category ?? OTHER) === category) &&
      (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)),
  );

  const lineTotal = (l: Line) => num(l.qty) * num(l.unitPrice) * (1 - num(l.discount) / 100);
  const total = lines.reduce((s, l) => s + lineTotal(l), 0);
  /** How much of the product's stock a line uses, in its stock unit. */
  const stockUsed = (l: Line) => {
    const p = byId.get(l.productId);
    const factor = l.variant
      ? l.alt ? 1 : p?.variants.find((v) => v.label === l.variant)?.weight
      : l.alt ? p?.alt_factor : 1;
    return num(l.qty) * (factor ?? 1);
  };
  const unitOf = (l: Line, p: Product) => (l.variant ? (l.alt ? p.unit : "pc") : l.alt ? p.alt_unit! : p.unit);
  const isCash = /cash|esp[eè]ce|نقد/i.test(payment) && !/delivery|livraison|توصيل/i.test(payment);
  const given = num(tendered);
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
      setPaid(true);
      charged.current = null;
    }
  }, [state]);

  // A tap adds one piece (a single date, a single chocolate); the basket line
  // can be switched to weight. A product with variants is added one variant
  // at a time, each on its own line at its own price.
  function add(p: Product, v?: Variant) {
    setReceipt(null);
    const key = lineKey(p.id, v?.label);
    setLines((ls) => {
      const found = ls.find((l) => l.key === key);
      // A line being weighed is left alone: another tap must not add a whole kilo.
      if (found && (v ? found.alt : p.alt_unit && found.alt !== pieceIsAlt(p))) return ls;
      if (found) return ls.map((l) => (l === found ? { ...l, qty: String(num(l.qty) + 1) } : l));
      const alt = !v && pieceIsAlt(p);
      const price = v ? v.price : alt ? p.alt_price : p.price;
      return [...ls, { key, productId: p.id, variant: v?.label ?? "", qty: "1", unitPrice: String(price), discount: "", alt }];
    });
  }
  /** Search's Enter: a product with variants needs a tap on the right price. */
  const quickAdd = (p: Product) => (p.variants.length ? p.variants.length === 1 && add(p, p.variants[0]) : add(p));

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
      setOpen(lines.find((l) => !(num(l.qty) > 0))!.key);
      return;
    }
    const fd = new FormData();
    fd.set("date", canBackdate && saleDate ? saleDate : today);
    fd.set("channel", channel);
    fd.set("payment", payment);
    fd.set("customer", customer);
    if (paid) fd.set("paid", "on");
    fd.set(
      "lines",
      JSON.stringify(
        lines.map((l) => ({
          productId: l.productId, variant: l.variant || null, qty: num(l.qty), unitPrice: num(l.unitPrice), discount: num(l.discount), alt: l.alt,
        })),
      ),
    );
    charged.current = { total, tendered: isCash && paid && given > 0 ? given : null };
    startTransition(() => run(fd));
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      {/* ── products ─────────────────────────────────── */}
      <section aria-label={t.pos.products} className="min-w-0 space-y-4">
        <input
          ref={searchRef}
          className="g-input"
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
          <div className="flex flex-wrap gap-2" role="group" aria-label={t.common.category}>
            {categories.map((c) => (
              <button
                key={c}
                type="button"
                className={`g-btn g-btn-sm ${c === category ? "" : "g-btn-ghost"}`}
                aria-pressed={c === category}
                onClick={() => setCategory(c)}
              >
                {categoryLabel(c)}
              </button>
            ))}
          </div>
        )}
        {shown.length ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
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
                            className={`g-btn g-btn-sm flex-1 flex-col px-2 leading-tight ${n > 0 ? "" : "g-btn-ghost"}`}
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
                    <span className="tabular-nums font-medium" dir="ltr">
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
      <section aria-label={t.pos.basket} className="g-card space-y-4 lg:sticky lg:top-6">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg">{t.pos.basket}</h2>
          {lines.length > 0 && (
            <button type="button" className="g-link-danger" onClick={() => (setLines([]), setOpen(null))}>
              {t.pos.clear}
            </button>
          )}
        </div>

        {canBackdate && (
          <div className="space-y-1">
            <label className="block">
              <span className="g-label">{t.pos.saleDate}</span>
              <input
                className="g-input"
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

        {receipt && !lines.length ? (
          <div className="g-panel space-y-2 text-center" role="status">
            <p className="font-medium text-[var(--g-good)]">{receipt.message}</p>
            <p className="text-2xl tabular-nums">
              {mad(receipt.total)} {t.cur}
            </p>
            {receipt.tendered != null && (
              <p className="g-muted text-sm">
                {fill(t.pos.received, { amount: mad(receipt.tendered) })} · {t.pos.change}{" "}
                <span className="font-medium text-[var(--color-ivoire)] tabular-nums">{mad(receipt.tendered - receipt.total)}</span>
              </p>
            )}
            {receipt.no && (
              <a href={`/gestion/print/receipt/${receipt.no}?print=1`} target="_blank" rel="noopener" className="g-btn g-btn-ghost mt-2 w-full">
                {t.sale.printReceipt}
              </a>
            )}
            <button type="button" className="g-btn mt-2 w-full" onClick={() => (setReceipt(null), searchRef.current?.focus())}>
              {t.pos.nextCustomer}
            </button>
          </div>
        ) : !lines.length ? (
          <p className="g-muted py-6 text-center text-sm">{t.pos.tapToStart}</p>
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
                <li key={l.key} className="py-3 first:pt-0">
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      className="min-w-0 text-start"
                      aria-expanded={editing}
                      onClick={() => setOpen(editing ? null : l.key)}
                    >
                      <span className="block truncate font-medium">{name}</span>
                      <span className="g-muted block text-xs">
                        <span dir="ltr">
                          {mad(num(l.unitPrice))}
                          {unitOf(l, p) !== "U" && ` /${unitOf(l, p)}`}
                        </span>
                        {num(l.discount) > 0 && ` −${num(l.discount)}%`} · {editing ? t.pos.done : changed ? t.pos.edited : t.pos.editPrice}
                      </span>
                    </button>
                    <span className="shrink-0 tabular-nums font-medium">{mad(lineTotal(l))}</span>
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      className="g-btn g-btn-ghost g-btn-sm w-9"
                      aria-label={fill(t.pos.oneLess, { name })}
                      onClick={() => (num(l.qty) > 1 ? update(l.key, { qty: String(num(l.qty) - 1) }) : remove(l.key))}
                    >
                      −
                    </button>
                    <input
                      className="g-input w-16 px-1 py-1 text-center tabular-nums"
                      inputMode="decimal"
                      aria-label={fill(t.pos.qtyOf, { name })}
                      value={l.qty}
                      onChange={(e) => update(l.key, { qty: e.target.value })}
                    />
                    <button
                      type="button"
                      className="g-btn g-btn-ghost g-btn-sm w-9"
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
                            className={`g-btn g-btn-sm px-2 ${l.alt === alt ? "" : "g-btn-ghost"}`}
                            aria-pressed={l.alt === alt}
                            onClick={() =>
                              l.alt !== alt &&
                              // Switching to weight clears the qty so it gets keyed in, not left at "2 kg".
                              update(l.key, l.variant
                                ? {
                                    alt,
                                    qty: alt ? "" : "1",
                                    unitPrice: String(alt ? p.price : p.variants.find((v) => v.label === l.variant)?.price ?? p.price),
                                  }
                                : {
                                    alt,
                                    qty: alt === pieceIsAlt(p) ? "1" : "",
                                    unitPrice: String(alt ? p.alt_price : p.price),
                                  })
                            }
                          >
                            {l.variant ? (alt ? p.unit : "pc") : alt ? p.alt_unit : p.unit}
                          </button>
                        ))}
                      </div>
                    ) : (
                      unitOf(l, p) !== "U" && <span className="g-muted text-xs">{unitOf(l, p)}</span>
                    )}
                    <button type="button" className="g-link-danger ms-auto" onClick={() => remove(l.key)}>
                      {t.common.remove}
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
                        />
                      </label>
                    </div>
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

        {lines.length > 0 && (
          <>
            <div className="flex items-baseline justify-between border-t border-[var(--g-line)] pt-4">
              <span className="g-muted text-sm">
                {fill(t.pos.productCount, { n: lines.length })}
              </span>
              <span className="text-2xl tabular-nums">
                {mad(total)} <span className="text-sm">{t.cur}</span>
              </span>
            </div>

            <div>
              <span className="g-label">{t.common.payment}</span>
              <div className="grid grid-cols-2 gap-2" role="group" aria-label={t.common.payment}>
                {payments.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`g-btn g-btn-sm ${m === payment ? "" : "g-btn-ghost"}`}
                    aria-pressed={m === payment}
                    onClick={() => setPayment(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            {isCash && paid && (
              <div className="grid grid-cols-2 items-end gap-2">
                <label className="block">
                  <span className="g-label">{t.pos.cashReceived}</span>
                  <input
                    className="g-input"
                    inputMode="decimal"
                    placeholder={mad(total)}
                    value={tendered}
                    onChange={(e) => setTendered(e.target.value)}
                  />
                </label>
                <p className="pb-2 text-end text-sm">
                  {given > 0 && (
                    <>
                      <span className="g-muted">{change < 0 ? t.pos.short : t.pos.change} </span>
                      <span className={`font-medium tabular-nums ${change < 0 ? "text-[var(--g-bad)]" : ""}`}>
                        {mad(Math.abs(change))}
                      </span>
                    </>
                  )}
                </p>
              </div>
            )}

            <label className="block">
              <span className="g-label">{t.common.customerOptional}</span>
              <input
                className="g-input"
                list="pos-customers"
                placeholder={t.common.walkIn}
                autoComplete="off"
                value={customer}
                onChange={(e) => setCustomer(e.target.value)}
              />
              <datalist id="pos-customers">
                {customers.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={paid}
                onChange={(e) => setPaid(e.target.checked)}
                className="size-4 accent-[var(--color-accent)]"
              />
              {t.common.paidNow}
            </label>

            <button type="button" className="g-btn w-full py-3 text-base" disabled={pending} onClick={charge}>
              {pending ? t.common.saving : fill(t.pos.charge, { amount: mad(total) })}
            </button>
            {state?.error && (
              <p key={state.at} role="alert" className="text-sm text-[var(--g-bad)]">
                {state.error}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
