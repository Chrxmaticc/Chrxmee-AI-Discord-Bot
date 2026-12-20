import { ok, guard } from "@/lib/api";
import { list } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const g = await guard();
  if (g) return g;
  const [activity, tasks, runs] = await Promise.all([list("activity", 40), list("tasks", 20), list("team_runs", 10)]);
  return ok({ activity, tasks, runs: runs.map((r) => ({ id: r.id, prompt: r.prompt, final: r.final, createdAt: r.createdAt })) });
}
