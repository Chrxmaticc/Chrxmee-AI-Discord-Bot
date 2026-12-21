import { ok, guard, body } from "@/lib/api";
import { get, insert } from "@/lib/store";

export const dynamic = "force-dynamic";

const KEY = "memory:owner";

export async function GET() {
  const g = await guard();
  if (g) return g;
  return ok({ facts: (await get("settings", KEY))?.value?.facts || [] });
}

export async function POST(req: Request) {
  const g = await guard();
  if (g) return g;
  const { fact, remove } = await body<{ fact?: string; remove?: string }>(req);
  const cur = (await get("settings", KEY))?.value || { facts: [] as string[] };
  if (remove) cur.facts = cur.facts.filter((f: string) => f !== remove);
  else if (fact) {
    const f = String(fact).trim().slice(0, 300);
    if (f && !cur.facts.includes(f)) cur.facts.push(f);
  }
  await insert("settings", { value: cur }, KEY);
  return ok({ facts: cur.facts });
}
