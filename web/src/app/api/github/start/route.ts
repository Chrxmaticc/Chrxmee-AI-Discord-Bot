import { ok, bad, guard } from "@/lib/api";
import { oauthUrl } from "@/lib/github";
import { makeToken } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Returns the GitHub OAuth URL for the browser to open. */
export async function GET(req: Request) {
  const g = await guard();
  if (g) return g;
  const origin = new URL(req.url).origin;
  const state = makeToken();
  const url = oauthUrl(state, `${origin}/api/github/callback`);
  if (!url) return bad("github oauth is not set up — add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET, or paste a token in settings");
  return ok({ url });
}
