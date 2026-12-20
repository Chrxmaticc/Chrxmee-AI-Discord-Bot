// One bot turn: build the prompt, loop over tool calls, return the answer.
// The loop is bounded (maxSteps) so a Vercel function can't run forever.

import { chat, type ChatMsg, type ToolCall } from "./ai";
import { buildSystemPrompt, type ModeKey, type ModelKey, pickSmartModel } from "./personality";
import { runTool, toolDefs, type ToolCtx } from "./tools";
import { get, insert, update } from "./store";

export interface BotDoc {
  id: string;
  name: string;
  emoji?: string;
  mode: ModeKey;
  model: ModelKey;
  customPrompt?: string;
  repo?: string;
  branch?: string;
  tools?: string[];
  emailTo?: string;
  schedule?: string; // "" | "hourly" | "daily" | "weekly"
  instruction?: string; // what it does on its schedule
  enabled?: boolean;
  status?: string;
  lastRun?: number;
  history?: ChatMsg[];
}

export interface RunResult {
  bot: BotDoc;
  reply: string;
  steps: { tool: string; args: string; result: string }[];
  images: string[];
  model: string;
  provider: string;
  error?: string;
}

const EMAIL_SAFE: ToolCall[] = [];

export async function runBot(botId: string, userText: string, opts: { maxSteps?: number; modeOverride?: ModeKey; modelOverride?: ModelKey; save?: boolean } = {}): Promise<RunResult> {
  const bot = (await get("bots", botId)) as BotDoc | null;
  if (!bot) throw new Error("bot not found");
  const maxSteps = opts.maxSteps ?? 5;
  const allow = bot.tools?.length ? bot.tools : ["web_search", "fetch_url", "repo_tree", "repo_read_file", "remember"];
  const facts = (await get("settings", "memory:owner"))?.value?.facts || [];
  const gh = (await get("settings", "github"))?.value;

  const system = buildSystemPrompt({
    name: bot.name,
    mode: opts.modeOverride || bot.mode,
    model: bot.model,
    customPrompt: bot.customPrompt,
    facts,
    repo: gh?.accessToken && bot.repo ? [bot.repo, bot.branch].filter(Boolean).join(" @") : undefined,
    email: process.env.EMAIL_INBOUND_ADDRESS || undefined,
    extra: [
      `Your name is ${bot.name}. Stay in character as Chromed, but this is your name for the team.`,
      "When you use a tool, never paste raw JSON to the user. Summarize in your own voice.",
      "If the user asked you to send email or change repo files, do it with tools. Email always waits for the user's OK first.",
      bot.instruction ? `Your standing job: ${bot.instruction}` : "",
    ].filter(Boolean).join("\n"),
  });

  const ctx: ToolCtx = {
    botId: bot.id,
    botName: bot.name,
    repo: bot.repo,
    branch: bot.branch,
    emailTo: bot.emailTo,
    userId: "owner",
    allow,
  };
  const tools = toolDefs(allow);

  const history: ChatMsg[] = Array.isArray(bot.history) ? bot.history.slice(-16) : [];
  const messages: ChatMsg[] = [{ role: "system", content: system }, ...history, { role: "user", content: userText }];

  const chosenModel: ModelKey = opts.modelOverride || bot.model || "auto";
  const modelKey = chosenModel === "auto" ? pickSmartModel(userText) : chosenModel;
  const steps: RunResult["steps"] = [];
  const images: string[] = [];
  let reply = "";
  let model = "";
  let provider = "";
  let error: string | undefined;

  try {
    for (let i = 0; i <= maxSteps; i++) {
      const lastTry = i === maxSteps;
      // On the last step, stop offering tools so the model has to answer in text.
      const r = await chat(modelKey, messages, {
        temperature: (opts.modeOverride || bot.mode) === "insane" ? 0.9 : 0.75,
        maxTokens: 1500,
        tools: lastTry ? undefined : tools,
      });
      model = r.model;
      provider = r.provider;
      if (!r.tool_calls.length) {
        reply = r.content;
        break;
      }
      messages.push({ role: "assistant", content: r.content || null, tool_calls: r.tool_calls });
      for (const tc of r.tool_calls.slice(0, 4)) {
        const name = tc.function?.name;
        const rawArgs = tc.function?.arguments || "{}";
        const result = await runTool(name, rawArgs, ctx);
        if (name === "generate_image") {
          try {
            const u = JSON.parse(result).url;
            if (u) images.push(u);
          } catch {}
        }
        steps.push({ tool: name, args: rawArgs.slice(0, 400), result: result.slice(0, 600) });
        messages.push({ role: "tool", tool_call_id: tc.id, content: result });
      }
    }
    if (!reply) reply = "…i ran out of steps. ask me again, shorter.";
  } catch (e: any) {
    error = e?.message || "run failed";
    reply = `bruh the model broke — ${error}`;
  }

  if (opts.save !== false) {
    const nextHistory: ChatMsg[] = [
      ...history,
      { role: "user" as const, content: userText },
      { role: "assistant" as const, content: reply },
    ].slice(-24);
    await update("bots", botId, {
      history: nextHistory,
      lastRun: Date.now(),
      lastReply: reply,
      lastSteps: steps,
      lastModel: model,
      lastProvider: provider,
      lastError: error || null,
    });
    await insert("activity", { bot: bot.name, kind: "chat", text: userText.slice(0, 120), meta: { model, provider, error: error || null } });
  }

  return { bot, reply, steps, images, model, provider, error };
}
