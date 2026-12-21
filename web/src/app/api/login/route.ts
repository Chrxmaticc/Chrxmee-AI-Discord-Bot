import { ok, bad, body } from "@/lib/api";
import { checkPassword, makeToken, COOKIE_NAME, gateEnabled } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!gateEnabled()) return ok({ ok: true });
  const { password } = await body<{ password?: string }>(req);
  if (!password || !checkPassword(password)) return bad("wrong password", 401);
  const res = ok({ ok: true });
  res.cookies.set(COOKIE_NAME, makeToken(), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return res;
}

export async function DELETE() {
  const res = ok({ ok: true });
  res.cookies.set(COOKIE_NAME, "", { path: "/", maxAge: 0 });
  return res;
}
