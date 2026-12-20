import { ok, bad, guard, body } from "@/lib/api";
import { getToken, setToken, myRepos, gh } from "@/lib/github";

export const dynamic = "force-dynamic";

export async function GET() {
  const g = await guard();
  if (g) return g;
  const t = await getToken();
  if (!t || t.login === "env") return ok({ connected: Boolean(t), env: Boolean(t), login: t?.login || null, repos: [] });
  try {
    const repos = await myRepos(t.accessToken);
    return ok({ connected: true, login: t.login, avatar: t.avatar, kind: t.kind, repos });
  } catch (e: any) {
    return ok({ connected: true, login: t.login, avatar: t.avatar, kind: t.kind, repos: [], error: e.message });
  }
}

/** Save a personal access token manually. */
export async function POST(req: Request) {
  const g = await guard();
  if (g) return g;
  const { token } = await body<{ token?: string }>(req);
  const tok = String(token || "").trim();
  if (!tok) return bad("paste a GitHub token");
  try {
    const user = await gh<any>("/user", tok);
    await setToken({ accessToken: tok, login: user.login, avatar: user.avatar_url, kind: "pat" });
    return ok({ connected: true, login: user.login });
  } catch (e: any) {
    return bad(`token rejected: ${e.message}`);
  }
}

export async function DELETE() {
  const g = await guard();
  if (g) return g;
  await setToken(null);
  return ok({ ok: true });
}
