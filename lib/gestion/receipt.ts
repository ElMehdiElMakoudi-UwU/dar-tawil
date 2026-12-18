import type { Row } from "./escpos";
import { dateLabel, mad, qty } from "./format";
import type { Business, Sale } from "./queries";

/*
 * The ticket's lines, once: rendered as HTML for the screen and the browser
 * print, and as ESC/POS for the roll printer, so both always say the same.
 */

const vatRate = (b: Business) => Number(b.vat_rate) || 0;
const time = (d: Date) =>
  new Intl.DateTimeFormat("fr-FR", { timeZone: "Africa/Casablanca", hour: "2-digit", minute: "2-digit" }).format(d);

/** The ticket's payment line in French, whatever the list entry is called. */
const PAYMENT_FR: [RegExp, string][] = [
  [/delivery|livraison/i, "Paiement à la livraison"],
  [/cash|esp[eè]ce|نقد/i, "Espèces"],
  [/card|carte/i, "Carte bancaire"],
  [/transfer|virement/i, "Virement"],
  [/cheque|chèque/i, "Chèque"],
];
const paymentFr = (p: string) => PAYMENT_FR.find(([re]) => re.test(p))?.[1] ?? p;

export function receiptRows(sale: Sale, b: Business, given: number): Row[] {
  const isReturn = !!sale.return_of_no;
  const total = Math.abs(sale.total);
  const isCash = !!sale.payment && /cash|esp[eè]ce|نقد/i.test(sale.payment) && !/delivery|livraison/i.test(sale.payment);
  const showChange = !isReturn && sale.paid && isCash && given >= total - 0.005;
  const onAccount = !isReturn && !sale.paid && !sale.payment;
  // The haggled remise sits inside every line's discount; show the lines without it, then the remise once.
  const keep = sale.rebate && !isReturn ? 1 - sale.rebate.amount / sale.rebate.subtotal : 1;
  const rows: (Row | false | "" | null | undefined)[] = [
    { k: "brand", text: b.business_name || "Dar Tawil" },
    b.address && { k: "center", text: b.address },
    b.city && { k: "center", text: b.city },
    b.phone && { k: "center", text: `Tél. ${b.phone}` },
    b.ice && { k: "center", text: `ICE ${b.ice}` },
    { k: "hr" },
    { k: "center", text: isReturn ? `AVOIR ${sale.no}` : `TICKET ${sale.no}`, bold: true },
    isReturn && { k: "center", text: `sur la vente ${sale.return_of_no}` },
    { k: "row", left: dateLabel(sale.date, "fr"), right: time(sale.created_at) },
    sale.customer && { k: "text", text: `Client : ${sale.customer}${sale.phone ? ` · ${sale.phone}` : ""}` },
    sale.created_by && { k: "text", text: `Vendeur : ${sale.created_by}` },
    { k: "hr" },
    ...sale.lines.flatMap((l): Row[] => [
      { k: "text", text: l.product, bold: true, cls: "p-item" },
      {
        k: "row",
        left:
          `${qty(Math.abs(l.qty))}${l.unit !== "U" ? ` ${l.unit}` : ""} × ${mad(l.unit_price)}` +
          (l.discount_pct / 100 > 1 - keep + 1e-6 ? ` −${qty(100 - (100 - l.discount_pct) / keep)}%` : ""),
        right: mad(Math.abs(l.total) / keep),
        rightCls: "p-amount",
      },
    ]),
    { k: "hr" },
    { k: "text", text: `${sale.lines.length} article${sale.lines.length > 1 ? "s" : ""}`, cls: "p-small" },
    keep < 1 && { k: "row", left: "Sous-total", right: mad(sale.rebate!.subtotal) },
    keep < 1 && { k: "row", left: "Remise", right: `−${mad(sale.rebate!.amount)}` },
    { k: "row", left: isReturn ? "REMBOURSÉ" : "TOTAL", right: `${mad(total)} MAD`, total: true, cls: "p-total" },
    vatRate(b) > 0 && {
      k: "row",
      left: `dont TVA ${qty(vatRate(b))} %`,
      right: mad(total - total / (1 + vatRate(b) / 100)),
      cls: "p-small",
    },
    sale.payment && { k: "row", left: "Paiement", right: paymentFr(sale.payment) },
    onAccount && { k: "row", left: "Paiement", right: "Compte client" },
    showChange && { k: "row", left: "Espèces reçues", right: mad(given) },
    showChange && { k: "row", left: "Monnaie rendue", right: mad(given - total), bold: true },
    !isReturn && !sale.paid && sale.received > 0 && { k: "row", left: "Déjà réglé", right: mad(sale.received) },
    !isReturn && !sale.paid && { k: "row", left: "Reste à payer", right: mad(sale.owed), bold: true },
    { k: "hr" },
    { k: "center", text: b.receipt_footer || "Merci de votre visite !", bold: true, cls: "p-thanks" },
  ];
  return rows.filter((r): r is Row => !!r);
}
