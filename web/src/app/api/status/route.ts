import { ok } from "@/lib/api";
import { gateEnabled, isAuthed } from "@/lib/auth";
import { getSetting } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const authed = await isAuthed();
  const base = {
    beta: true,
    locked: gateEnabled() && !authed,
    features: {
      kilo: true,
      openrouter: Boolean(process.env.OPENROUTER_API_KEY),
      groq: Boolean(process.env.GROQ_API_KEY),
      navy: Boolean(process.env.NAVY_API_KEY),
      openai: Boolean(process.env.OPENAI_API_KEY),
      githubOauth: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
      githubPat: Boolean(process.env.GITHUB_TOKEN),
      emailSend: Boolean(process.env.RESEND_API_KEY),
      emailInbound: Boolean(process.env.EMAIL_INBOUND_ADDRESS),
      database: Boolean(process.env.DATABASE_URL),
      cron: Boolean(process.env.CRON_SECRET),
    },
  };
  if (!authed) return ok(base);
  const gh = await getSetting<{ login?: string; avatar?: string; kind?: string } | null>("github", null);
  return ok({
    ...base,
    github: gh ? { login: gh.login, avatar: gh.avatar, kind: gh.kind } : null,
  });
}
