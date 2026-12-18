import { requireUser } from "@/lib/gestion/auth";
import { escpos } from "@/lib/gestion/escpos";
import { getBusiness, getSale } from "@/lib/gestion/queries";
import { receiptRows } from "@/lib/gestion/receipt";

/** GET /gestion/print/receipt/{no}/escpos?given= — the ticket as bytes for the roll printer. */
export async function GET(req: Request, ctx: RouteContext<"/gestion/print/[doc]/[no]/escpos">) {
  await requireUser();
  const { doc, no } = await ctx.params;
  if (doc !== "receipt") return new Response(null, { status: 404 });
  const [sale, business] = await Promise.all([getSale(decodeURIComponent(no)), getBusiness()]);
  if (!sale) return new Response(null, { status: 404 });
  const given = Number(new URL(req.url).searchParams.get("given")) || 0;
  return new Response(escpos(receiptRows(sale, business, given)), {
    headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" },
  });
}
