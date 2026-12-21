// Multiple bots that work at once.
// - runTeam: every enabled bot answers the same prompt in parallel.
// - teamAll: one planner bot splits the task across the team, each bot does its part in parallel,
//            then the planner stitches the answers together.
// - runDueScheduled: cron entry; runs each enabled bot that has a schedule and a standing job.
// - runQueuedTasks: cron entry; runs tasks other bots handed over with delegate_task.

import { chat } from "./ai";
import { runBot, type RunResult } from "./agent";
import { get, list, update, insert } from "./store";

export const TEAM_CONCURRENCY_LIMIT = 6;

export async function runTeam(prompt: string): Promise<RunResult[]> {
  const bots = (await list("bots", 100)).filter((b) => b.enabled !== false);
  return runAll(bots.map((b) => b.id), prompt);
}

async function runAll(ids: string[], prompt: string, perBot?: Record<string, string>): Promise<RunResult[]> {
  const results = await Promise.all(
    ids.map(async (id) => {
      try {
        return await runBot(id, perBot?.[id] || prompt);
      } catch (e: any) {
        const bot = await get("bots", id);
        return { bot, reply: `failed: ${e.message}`, steps: [], images: [], model: "", provider: "", error: e.message } as unknown as RunResult;
      }
    })
  );
  return results;
}

function parsePlan(raw: string, bots: any[]): { botId: string; task: string }[] {
  let text = raw.replace(/```json|```/g, "").trim();
  const m = text.match(/\[[\s\S]*\]/);
  if (m) text = m[0];
  try {
    const arr = JSON.parse(text);
    if (Array.isArray(arr)) {
      return arr
        .map((x) => ({ botId: String(x.bot_id || x.id || ""), task: String(x.task || "") }))
        .filter((x) => x.botId && x.task && bots.some((b) => b.id === x.botId));
    }
  } catch {}
  return [];
}

export async function teamAll(prompt: string): Promise<{ plan: { botId: string; name: string; task: string }[]; results: RunResult[]; final: string; error?: string }> {
  const bots = (await list("bots", 100)).filter((b) => b.enabled !== false).slice(0, TEAM_CONCURRENCY_LIMIT);
  if (!bots.length) return { plan: [], results: [], final: "no bots yet — make one in the bots panel", error: "no bots" };

  const roster = bots
    .map((b) => {
      const toolList = allowList(b).join(", ");
      return `- bot_id: ${b.id} | name: ${b.name} | mode: ${b.mode} | tools: ${toolList}${b.repo ? ` | repo: ${b.repo}` : ""}${b.instruction ? ` | job: ${b.instruction}` : ""}${b.customPrompt ? ` | persona: ${String(b.customPrompt).slice(0, 120)}` : ""}`;
    })
    .join("\n");

  let plan: { botId: string; task: string }[] = [];
  try {
    const raw = await chat("auto", [
      { role: "system", content: "You are Chromed's planner. Break the user's task into parts and assign each part to the best bot from the roster. Reply ONLY with a JSON array like [{\"bot_id\":\"...\",\"task\":\"...\"}]. Use 1 to " + bots.length + " bots. Skip bots that are not useful. Each task must be self-contained." },
      { role: "user", content: `ROSTER:\n${roster}\n\nTASK:\n${prompt}` },
    ], { temperature: 0.3, maxTokens: 500, only: ["groq", "openrouter", "openai", "navy"] });
    plan = parsePlan(raw.content, bots);
  } catch {
    plan = [];
  }
  if (!plan.length) {
    // Planner failed → everyone just answers, or the first bot alone.
    plan = bots.slice(0, 3).map((b) => ({ botId: b.id, task: prompt }));
  }

  const perBot: Record<string, string> = {};
  for (const p of plan) perBot[p.botId] = p.task;
  const results = await runAll(plan.map((p) => p.botId), prompt, perBot);

  let final = "";
  try {
    const joined = results
      .map((r) => `### ${r.bot?.name || "bot"}\nTask: ${perBot[r.bot.id]}\nAnswer:\n${r.reply}`)
      .join("\n\n");
    const synth = await chat("thinker", [
      { role: "system", content: "You are Chromed, the team lead. Merge your bots' answers into ONE final answer for the user. Keep Chromed's voice (lowercase, slang, swears ok, no slurs). Don't say 'the agents said'. Be direct and complete. Mention any repo changes, images, or emails that were made or are waiting for approval." },
      { role: "user", content: `USER TASK:\n${prompt}\n\nBOT ANSWERS:\n${joined}` },
    ], { temperature: 0.7, maxTokens: 1600 });
    final = synth.content;
  } catch {
    final = results[0]?.reply || "the team answered but the summary failed";
  }

  const fullPlan = plan.map((p) => ({ ...p, name: bots.find((b) => b.id === p.botId)?.name || "bot" }));
  await insert("team_runs", { prompt, plan: fullPlan, results: results.map((r) => ({ botId: r.bot?.id, name: r.bot?.name, reply: r.reply, images: r.images, error: r.error })), final });
  return { plan: fullPlan, results, final };
}

function allowList(b: any): string[] {
  return b.tools?.length ? b.tools : ["web_search", "fetch_url", "repo_tree", "repo_read_file", "remember"];
}

function due(interval: string | undefined, lastRun: number | undefined, now: number) {
  const hr = 3600 * 1000;
  if (!interval) return false;
  const gap = interval === "hourly" ? hr : interval === "daily" ? 24 * hr : interval === "weekly" ? 7 * 24 * hr : 0;
  if (!gap) return false;
  // 10% tolerance so cron spacing doesn't skip a slot.
  return !lastRun || now - lastRun >= gap * 0.9;
}

export async function runDueScheduled(now = Date.now()) {
  const bots = (await list("bots", 100)).filter((b) => b.enabled !== false && b.instruction && due(b.schedule, b.lastRun, now));
  // Keep each cron run under Vercel's time box: at most 3 bots per tick.
  const picked = bots.slice(0, 3);
  const results: any[] = [];
  for (const b of picked) {
    const prompt = `Scheduled run (${b.schedule}). Do your standing job now. Your output goes to the activity feed.\nStanding job: ${b.instruction}`;
    try {
      const r = await runBot(b.id, prompt, { maxSteps: 3 });
      await update("bots", b.id, { lastRun: now });
      await insert("activity", { bot: b.name, kind: "scheduled", text: (r.reply || "").slice(0, 160), meta: { model: r.model, provider: r.provider } });
      results.push({ bot: b.name, ok: !r.error });
    } catch (e: any) {
      results.push({ bot: b.name, ok: false, error: e.message });
    }
  }
  return { ran: picked.length, left: Math.max(0, bots.length - picked.length), results };
}

export async function runQueuedTasks(now = Date.now()) {
  const tasks = (await list("tasks", 50)).filter((t) => t.status === "queued" && now - (t.createdAt || 0) > 5 * 1000).slice(0, 4);
  const results: any[] = [];
  for (const t of tasks) {
    await update("tasks", t.id, { status: "running" });
    try {
      const r = await runBot(t.botId, `Task handed to you by ${t.from || "another bot"}:\n${t.prompt}`, { maxSteps: 4 });
      await update("tasks", t.id, { status: r.error ? "failed" : "done", result: r.reply.slice(0, 4000), error: r.error || null });
      results.push({ task: t.title, ok: !r.error });
    } catch (e: any) {
      await update("tasks", t.id, { status: "failed", error: e.message });
      results.push({ task: t.title, ok: false, error: e.message });
    }
  }
  return { ran: tasks.length, results };
}
