import { ok, bad, guard, body } from "@/lib/api";
import { runBot } from "@/lib/agent";
import { getSetting } from "@/lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const g = await guard();
  if (g) return g;
  const { botId, prompt, mode, model } = await body<{ botId?: string; prompt?: string; mode?: string; model?: string }>(req);
  const text = String(prompt || "").trim();
  if (!text) return bad("empty prompt");
  if (text.length > 8000) return bad("prompt too long (8000 max)");
  const id = botId || (await getSetting("activeBot", ""));
  if (!id) return bad("no bot selected — make one first", 404);
  try {
    const r = await runBot(id, text, { modeOverride: (mode || undefined) as any, modelOverride: (model || undefined) as any });
    return ok({ reply: r.reply, steps: r.steps, images: r.images, model: r.model, provider: r.provider, bot: { id: r.bot.id, name: r.bot.name } });
  } catch (e: any) {
    if (/not found/.test(e.message)) return bad("bot not found", 404);
    return bad(e.message || "chat failed", 500);
  }
}
