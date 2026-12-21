import { ok, bad, guard, body } from "@/lib/api";
import { runTeam, teamAll } from "@/lib/team";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const g = await guard();
  if (g) return g;
  const { prompt, strategy } = await body<{ prompt?: string; strategy?: "team" | "parallel" }>(req);
  const text = String(prompt || "").trim();
  if (!text) return bad("empty prompt");
  if (text.length > 8000) return bad("prompt too long (8000 max)");

  if (strategy === "team") {
    const r = await teamAll(text);
    return ok({
      final: r.final,
      plan: r.plan,
      results: r.results.map((x) => ({ botId: x.bot?.id, name: x.bot?.name, reply: x.reply, images: x.images, steps: x.steps, model: x.model, provider: x.provider, error: x.error })),
    });
  }
  const results = await runTeam(text);
  return ok({
    results: results.map((x) => ({ botId: x.bot?.id, name: x.bot?.name, reply: x.reply, images: x.images, steps: x.steps, model: x.model, provider: x.provider, error: x.error })),
  });
}
