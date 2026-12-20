// Sending and reading email through Resend.
// Sending needs RESEND_API_KEY + EMAIL_FROM.
// Reading needs EMAIL_INBOUND_ADDRESS (set in Resend → Inbound) and the webhook pointed to /api/email/inbound.

import { insert, list, getSetting } from "./store";
import crypto from "node:crypto";

const RESEND = "https://api.resend.com";

export function emailFrom() {
  return process.env.EMAIL_FROM || "Chromed <onboarding@resend.dev>";
}

export async function sendEmail({ to, subject, text }: { to: string; subject: string; text: string }) {
  if (!process.env.RESEND_API_KEY) {
    throw new Error("email is not set up — add RESEND_API_KEY on the server");
  }
  const toList = to.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  if (!toList.length) throw new Error("no recipient");
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.55;color:#111">${escapeHtml(text).replace(/\n/g, "<br>")}</div>`;
  const res = await fetch(`${RESEND}/emails`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: emailFrom(), to: toList, subject: subject.slice(0, 200), text, html }),
    signal: AbortSignal.timeout(15000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`resend ${res.status}: ${data?.message || "send failed"}`);
  const rec = await insert("email_sent", { to: toList, subject, text: text.slice(0, 4000), resendId: data.id, direction: "sent" });
  return { id: data.id, to: toList, from: emailFrom(), record: rec.id };
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

export async function recentEmail(max = 10) {
  const rows = await list("email_inbox", max);
  return rows.map((r) => ({
    from: r.from,
    subject: r.subject,
    preview: String(r.text || "").slice(0, 500),
    date: r.date || new Date(r.createdAt).toISOString(),
  }));
}

/** Verify a Resend webhook signature (svix style) if the secret is set. */
export function verifyWebhook(raw: string, headers: Headers): boolean {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return true; // not configured; accept
  const id = headers.get("svix-id");
  const ts = headers.get("svix-timestamp");
  const sig = headers.get("svix-signature");
  if (!id || !ts || !sig) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = crypto.createHmac("sha256", key).update(`${id}.${ts}.${raw}`).digest("base64");
  return sig.split(" ").some((part) => {
    const v = part.split(",")[1];
    if (!v) return false;
    const a = Buffer.from(v);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

export async function ingestInbound(payload: any) {
  // Resend "email.received" event shape (best effort; fields are read loosely).
  const d = payload?.data || payload || {};
  const from = d.from || (Array.isArray(d.from_) ? d.from_.address : d.from_?.address) || "unknown";
  const subject = d.subject || "(no subject)";
  const text = d.text || d.html?.replace(/<[^>]+>/g, " ") || payload?.text || "";
  return insert("email_inbox", {
    from: String(from).slice(0, 300),
    subject: String(subject).slice(0, 300),
    text: String(text).slice(0, 8000),
    date: d.created_at || new Date().toISOString(),
  });
}

export async function emailStatus() {
  const s = await getSetting<{ inbound?: string }>("email", {});
  return {
    sending: Boolean(process.env.RESEND_API_KEY),
    from: emailFrom(),
    inbound: process.env.EMAIL_INBOUND_ADDRESS || s.inbound || null,
  };
}
