import { timingSafeEqual } from "node:crypto";
import { isLang } from "@/lib/gestion/i18n";
import { mailConfigured, sendMail } from "@/lib/gestion/mail";
import { adminRecipientsUnchecked } from "@/lib/gestion/queries";
import { weeklyEmail } from "@/lib/gestion/weekly";

/**
 * Sends the weekly summary to every active admin, each in their language.
 * Called by the server's scheduler every Monday morning with
 * "Authorization: Bearer $CRON_SECRET" (see README, Back office).
 */
export const dynamic = "force-dynamic";

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function POST(request: Request) {
  if (!authorized(request)) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!mailConfigured()) return Response.json({ error: "SMTP_URL is not set" }, { status: 500 });
  const sent: string[] = [];
  for (const a of await adminRecipientsUnchecked()) {
    const mail = await weeklyEmail(isLang(a.lang) ? a.lang : "fr");
    await sendMail(a.email, mail.subject, mail.html, mail.text);
    sent.push(a.email);
  }
  return Response.json({ sent: sent.length });
}
