import "server-only";
import nodemailer from "nodemailer";
import SMTPTransport from "nodemailer/lib/smtp-transport";

/**
 * Sends mail through any SMTP server (Gmail app password, Brevo, OVH, …),
 * configured by one variable: SMTP_URL=smtps://user:password@smtp.example.com:465.
 * MAIL_FROM (optional) is the sender shown, e.g. "Dar Tawil <gestion@dartawil.ma>".
 */
export const mailConfigured = () => !!process.env.SMTP_URL;

export async function sendMail(to: string, subject: string, html: string, text: string) {
  if (!process.env.SMTP_URL) throw new Error("SMTP_URL is not set");
  // nodemailer waits 2 minutes by default on a blocked port; fail fast instead.
  const transport = nodemailer.createTransport(
    new SMTPTransport({ url: process.env.SMTP_URL, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 }),
  );
  // Without MAIL_FROM, send as the SMTP login (most servers refuse any other sender anyway).
  const from = process.env.MAIL_FROM || decodeURIComponent(new URL(process.env.SMTP_URL).username);
  await transport.sendMail({ from, to, subject, html, text });
}
