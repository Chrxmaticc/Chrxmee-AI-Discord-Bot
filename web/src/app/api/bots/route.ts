import { ok, bad, guard, body } from "@/lib/api";
import { list, insert, get, update, remove, setSetting, getSetting } from "@/lib/store";
import { ALL_TOOL_NAMES } from "@/lib/tools";

export const dynamic = "force-dynamic";

export async function GET() {
  const g = await guard();
  if (g) return g;
  // Don't ship full chat history to the list.
  const bots = (await list("bots", 100)).map(({ history, ...rest }) => ({ ...rest, history: undefined }));
  const activeBot = await getSetting("activeBot", "");
  return ok({ bots, activeBot, toolNames: ALL_TOOL_NAMES });
}

export async function POST(req: Request) {
  const g = await guard();
  if (g) return g;
  const b = await body<any>(req);
  const name = String(b.name || "").trim().slice(0, 40);
  if (!name) return bad("give the bot a name");
  const tools = Array.isArray(b.tools) ? b.tools.filter((t: string) => ALL_TOOL_NAMES.includes(t)) : [];
  const bot = await insert("bots", {
    name,
    emoji: String(b.emoji || "🤖").slice(0, 8),
    mode: b.mode || "insane",
    model: b.model || "auto",
    customPrompt: String(b.customPrompt || "").slice(0, 4000),
    repo: String(b.repo || "").slice(0, 120),
    branch: String(b.branch || "").slice(0, 80),
    tools,
    emailTo: String(b.emailTo || "").slice(0, 200),
    schedule: ["hourly", "daily", "weekly"].includes(b.schedule) ? b.schedule : "",
    instruction: String(b.instruction || "").slice(0, 1000),
    enabled: b.enabled !== false,
    history: [],
  });
  if (!(await getSetting("activeBot", ""))) await setSetting("activeBot", bot.id);
  return ok({ bot: { ...bot, history: undefined } });
}

export async function PATCH(req: Request) {
  const g = await guard();
  if (g) return g;
  const b = await body<any>(req);
  if (b.activeBot) {
    if (!(await get("bots", b.activeBot))) return bad("bot not found", 404);
    await setSetting("activeBot", b.activeBot);
    return ok({ activeBot: b.activeBot });
  }
  if (!b.id) return bad("missing bot id");
  if (b.tools) b.tools = b.tools.filter((t: string) => ALL_TOOL_NAMES.includes(t));
  if (b.action === "clearHistory") {
    const bot = await update("bots", b.id, { history: [], lastReply: "", lastSteps: [] });
    return ok({ bot: bot ? { ...bot, history: undefined } : null });
  }
  const patch: any = {};
  for (const k of ["name", "emoji", "mode", "model", "customPrompt", "repo", "branch", "tools", "emailTo", "schedule", "instruction", "enabled"]) {
    if (b[k] !== undefined) patch[k] = b[k];
  }
  const bot = await update("bots", b.id, patch);
  if (!bot) return bad("bot not found", 404);
  return ok({ bot: { ...bot, history: undefined } });
}

export async function DELETE(req: Request) {
  const g = await guard();
  if (g) return g;
  const { id } = await body<{ id?: string }>(req);
  if (!id) return bad("missing bot id");
  await remove("bots", id);
  if ((await getSetting("activeBot", "")) === id) {
    const next = (await list("bots", 1))[0];
    await setSetting("activeBot", next?.id || "");
  }
  return ok({ ok: true });
}
