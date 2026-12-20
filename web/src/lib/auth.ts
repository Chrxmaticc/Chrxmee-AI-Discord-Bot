// Beta gate. One password (BETA_PASSWORD) for the whole beta. Optional.
// Cookie holds an HMAC of "chromed-beta" signed with SESSION_SECRET.

import crypto from "node:crypto";
import { cookies } from "next/headers";

const COOKIE = "chromed_beta";

function secret() {
  return process.env.SESSION_SECRET || "insecure-dev-secret-change-me";
}

function sign(v: string) {
  return crypto.createHmac("sha256", secret()).update(v).digest("base64url");
}

export function makeToken() {
  return `${Date.now()}.${sign("chromed-beta")}`;
}

export function checkToken(t: string | undefined | null) {
  if (!t) return false;
  const [, sig] = t.split(".");
  if (!sig) return false;
  const exp = sign("chromed-beta");
  return sig.length === exp.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp));
}

export function gateEnabled() {
  return Boolean(process.env.BETA_PASSWORD);
}

export async function isAuthed() {
  if (!gateEnabled()) return true;
  const c = await cookies();
  return checkToken(c.get(COOKIE)?.value);
}

export function checkPassword(pw: string) {
  const real = process.env.BETA_PASSWORD || "";
  if (!real) return true;
  const a = Buffer.from(crypto.createHash("sha256").update(pw).digest());
  const b = Buffer.from(crypto.createHash("sha256").update(real).digest());
  return crypto.timingSafeEqual(a, b);
}

export const COOKIE_NAME = COOKIE;

/** For cron / webhooks: Bearer CRON_SECRET (or x-cron-secret). */
export function checkCron(req: Request) {
  const s = process.env.CRON_SECRET;
  if (!s) return false;
  const h = req.headers.get("authorization") || "";
  return h === `Bearer ${s}` || req.headers.get("x-cron-secret") === s;
}
