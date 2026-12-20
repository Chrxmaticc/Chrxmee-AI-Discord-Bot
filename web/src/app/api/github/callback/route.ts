import { NextResponse } from "next/server";
import { exchangeCode, setToken } from "@/lib/github";
import { checkToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") || "";
  if (!code) return NextResponse.redirect(new URL("/?github=denied", url.origin));
  // CSRF check: state must be our signed token.
  if (!checkToken(state)) return NextResponse.redirect(new URL("/?github=badstate", url.origin));
  try {
    const redirectUri = `${url.origin}/api/github/callback`;
    const t = await exchangeCode(code, redirectUri);
    await setToken(t);
    return NextResponse.redirect(new URL("/?github=connected", url.origin));
  } catch (e: any) {
    return NextResponse.redirect(new URL(`/?github=error&msg=${encodeURIComponent(String(e.message || "").slice(0, 80))}`, url.origin));
  }
}
