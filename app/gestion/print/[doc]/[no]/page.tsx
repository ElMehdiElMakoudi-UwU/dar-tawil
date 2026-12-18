import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/gestion/auth";
import { dateLabel, mad, qty } from "@/lib/gestion/format";
import { getBusiness, getSale, type Business, type Sale } from "@/lib/gestion/queries";
import { receiptRows } from "@/lib/gestion/receipt";
import { ticketBytesUrl } from "@/lib/gestion/roll-printer";
import { amountInWords } from "@/lib/gestion/words";
import { PrintBar, ReceiptPage } from "./print-bar";
import "../../print.css";

/*
 * Receipts and invoices, outside the app chrome so they print clean.
 * Always in French, whatever the screen language: they go to customers and
 * to the accountant, and that is the language of Moroccan commercial papers.
 */

type Doc = "receipt" | "invoice";
const isDoc = (d: string): d is Doc => d === "receipt" || d === "invoice";

export async function generateMetadata({ params }: PageProps<"/gestion/print/[doc]/[no]">): Promise<Metadata> {
  const { doc, no } = await params;
  return { title: `${doc === "invoice" ? "Facture" : "Ticket"} ${decodeURIComponent(no)}` };
}

export default async function PrintPage({ params, searchParams }: PageProps<"/gestion/print/[doc]/[no]">) {
  await requireUser();
  const { doc, no } = await params;
  if (!isDoc(doc)) notFound();
  const [sale, business] = await Promise.all([getSale(decodeURIComponent(no)), getBusiness()]);
  if (!sale) notFound();
  if (doc === "invoice" && !sale.invoice) notFound();
  // The invoice a credit note corrects, to refer to it.
  const original = sale.return_of_no ? await getSale(sale.return_of_no) : null;
  const sp = await searchParams;
  const auto = sp.print === "1";
  // embed=1: shown inside the till, which has its own buttons and prints it from there.
  const embed = sp.embed === "1";
  // The cash the customer handed over, passed by the till so the ticket can show the change.
  const given = Number(sp.given) || 0;

  return (
    <div className={`p-doc p-${doc}${embed ? " p-embed" : ""}`} lang="fr" dir="ltr">
      {!embed && <PrintBar auto={auto} roll={doc === "receipt" ? ticketBytesUrl(sale.no, given) : undefined} />}
      {doc === "receipt" && <ReceiptPage />}
      {doc === "receipt" ? (
        <Receipt sale={sale} b={business} given={given} />
      ) : (
        <Invoice sale={sale} b={business} correcting={original?.invoice?.no ?? null} />
      )}
    </div>
  );
}

const vatRate = (b: Business) => Number(b.vat_rate) || 0;

function Receipt({ sale, b, given }: { sale: Sale; b: Business; given: number }) {
  return (
    <article className="p-sheet">
      {receiptRows(sale, b, given).map((r, i) => {
        const bold = "bold" in r && r.bold ? " p-strong" : "";
        const cls = "cls" in r && r.cls ? ` ${r.cls}` : "";
        if (r.k === "hr") return <hr key={i} />;
        if (r.k === "brand") return <p key={i} className="p-center p-brand">{r.text}</p>;
        if (r.k === "center") return <p key={i} className={`p-center${bold}${cls}`}>{r.text}</p>;
        if (r.k === "text") return <p key={i} className={(bold + cls).trim() || undefined}>{r.text}</p>;
        return (
          <p key={i} className={`p-row${bold}${cls}`}>
            <span>{r.left}</span>
            <span className={r.rightCls}>{r.right}</span>
          </p>
        );
      })}
    </article>
  );
}

function Invoice({ sale, b, correcting }: { sale: Sale; b: Business; correcting: string | null }) {
  const inv = sale.invoice!;
  const isCredit = !!sale.return_of_no;
  const rate = vatRate(b);
  const ttc = Math.abs(sale.total);
  const ht = rate > 0 ? ttc / (1 + rate / 100) : ttc;
  const legal = [
    b.rc && `RC ${b.rc}`, b.if_no && `IF ${b.if_no}`, b.ice && `ICE ${b.ice}`,
    b.patente && `Patente ${b.patente}`, b.cnss && `CNSS ${b.cnss}`,
  ].filter(Boolean);

  return (
    <article className="p-sheet">
      <header className="p-head">
        <div>
          <p className="p-brand">{b.legal_name || b.business_name || "Dar Tawil"}</p>
          {b.legal_name && b.business_name && b.legal_name !== b.business_name && <p>{b.business_name}</p>}
          {b.address && <p>{b.address}</p>}
          {b.city && <p>{b.city}</p>}
          {b.phone && <p>Tél. {b.phone}</p>}
          {b.email && <p>{b.email}</p>}
        </div>
        <div className="p-end">
          <p className="p-title">{isCredit ? "FACTURE D’AVOIR" : "FACTURE"}</p>
          <p className="p-strong">N° {inv.no}</p>
          <p>Date : {dateLabel(inv.date, "fr")}</p>
          <p>{isCredit ? `Avoir ${sale.no}` : `Vente ${sale.no}`}</p>
          {isCredit && <p>Se rapporte {correcting ? `à la facture ${correcting}` : `à la vente ${sale.return_of_no}`}</p>}
        </div>
      </header>

      <section className="p-client">
        <p className="p-label">Facturé à</p>
        <p className="p-strong">{inv.customer_name}</p>
        {inv.customer_address && <p>{inv.customer_address}</p>}
        {inv.customer_ice && <p>ICE {inv.customer_ice}</p>}
      </section>

      <table className="p-table">
        <thead>
          <tr>
            <th>Désignation</th>
            <th className="num">Qté</th>
            <th className="num">P.U. TTC</th>
            <th className="num">Remise</th>
            <th className="num">Total TTC</th>
          </tr>
        </thead>
        <tbody>
          {sale.lines.map((l) => (
            <tr key={l.id}>
              <td>
                {l.product} <span className="p-muted">({l.sku})</span>
              </td>
              <td className="num">
                {qty(Math.abs(l.qty))}
                {l.unit !== "U" && ` ${l.unit}`}
              </td>
              <td className="num">{mad(l.unit_price)}</td>
              <td className="num">{l.discount_pct ? `${qty(l.discount_pct)} %` : "—"}</td>
              <td className="num">{mad(Math.abs(l.total))}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <table className="p-totals">
        <tbody>
          {rate > 0 && (
            <>
              <tr>
                <td>Total HT</td>
                <td className="num">{mad(ht)}</td>
              </tr>
              <tr>
                <td>TVA {qty(rate)} %</td>
                <td className="num">{mad(ttc - ht)}</td>
              </tr>
            </>
          )}
          <tr className="p-strong">
            <td>{isCredit ? "Total de l’avoir TTC" : "Total TTC"}</td>
            <td className="num">{mad(ttc)} MAD</td>
          </tr>
          {!isCredit && sale.payment && (
            <tr>
              <td>Règlement</td>
              <td className="num">{sale.paid ? `${sale.payment} — réglée` : `${sale.payment} — reste ${mad(sale.owed)}`}</td>
            </tr>
          )}
        </tbody>
      </table>

      <p className="p-words">
        Arrêtée la présente {isCredit ? "facture d’avoir" : "facture"} à la somme de : <strong>{amountInWords(ttc)}</strong> TTC.
      </p>

      <footer className="p-foot">
        {b.invoice_footer && <p>{b.invoice_footer}</p>}
        {legal.length > 0 && <p>{legal.join(" · ")}</p>}
      </footer>
    </article>
  );
}
