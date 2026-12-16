// cogs/agent/runner.js — model + tool loop, plus undo.

const { agentChat } = require("./llm");
const { callAI } = require("../../events/messageCreate");
const { AGENT_TOOLS, runTool, undoAction, buildAgentSystemPrompt } = require("./tools");

const MAX_ROUNDS = 6;
const MAX_TOOL_CALLS = 24;

async function runAgent({ guild, member, prompt }) {
  const system = buildAgentSystemPrompt(guild, member);
  const messages = [
    { role: "system", content: system },
    { role: "user", content: String(prompt || "").slice(0, 1500) },
  ];

  const actions = [];
  const undo = [];
  const results = [];
  let finalText = "";
  let toolCallsUsed = 0;
  let modelError = null;

  for (let round = 0; round < MAX_ROUNDS; round++) {
    let res;
    try {
      res = await agentChat(messages, { tools: AGENT_TOOLS, temperature: 0.3, maxTokens: 1024 });
    } catch (err) {
      modelError = err;
      break;
    }

    if (res.toolCalls?.length) {
      messages.push({ role: "assistant", content: res.content || null, tool_calls: res.toolCalls });
      for (const tc of res.toolCalls.slice(0, 5)) {
        const name = tc.function?.name;
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || "{}"); } catch {}
        if (!name) continue;

        if (toolCallsUsed >= MAX_TOOL_CALLS) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify({ ok: false, error: "tool call limit reached for this request" }),
          });
          continue;
        }
        toolCallsUsed++;

        const out = await runTool(name, args, { guild, member });
        if (out.ok) {
          if (out.summary) actions.push(out.summary);
          if (out.undo?.length) undo.push(...out.undo);
          results.push(out.summary || out.result);
        } else {
          results.push(`failed ${name}: ${out.error}`);
        }
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(
            out.ok
              ? { ok: true, result: String(out.result || out.summary || "ok").slice(0, 3000) }
              : { ok: false, error: out.error }
          ),
        });
      }
      continue;
    }

    finalText = (res.content || "").trim();
    break;
  }

  if (!finalText && actions.length) {
    finalText = `done — ${actions.slice(0, 8).join("; ")}${actions.length > 8 ? ` (+${actions.length - 8} more)` : ""}`;
  }

  /* the model answered without calling any tool on a change request:
     ask for a json plan instead and run that */
  if (!actions.length && !undo.length && !modelError && looksLikeChangeRequest(prompt)) {
    const fallback = await fallbackPlan({ system, prompt, guild, member });
    if (fallback.actions.length || fallback.text) {
      return {
        text: fallback.text || finalText || "nothing changed.",
        actions: fallback.actions,
        undo: fallback.undo,
      };
    }
  }

  if (!finalText && !actions.length && modelError) {
    const fallback = await fallbackPlan({ system, prompt, guild, member });
    if (fallback.text || fallback.actions.length) {
      return { text: fallback.text, actions: fallback.actions, undo: fallback.undo };
    }
    throw modelError;
  }

  if (!finalText) finalText = "nothing changed.";
  return { text: finalText, actions, undo };
}

/* rough check: does the prompt ask for a server change? */
const CHANGE_RE = /\b(change|rename|create|make|add|delete|remove|set|move|edit|update|give|take|assign|kick|ban|unban|timeout|mute|unmute|nickname|purge|clear|lock|unlock|hide|show|invite|slowmode|nsfw|allow|deny|disable|enable|turn|put|switch|revert|undo|reset|wipe|fix|organize|reorganize|setup|archive|unarchive|pin|unpin|restrict|permit|grant|revoke)\b/i;

function looksLikeChangeRequest(prompt) {
  return CHANGE_RE.test(String(prompt || ""));
}

/* fallback when providers reject the native tool schema: ask for a json plan instead */
async function fallbackPlan({ system, prompt, guild, member }) {
  const toolList = AGENT_TOOLS.map(t => {
    const props = Object.keys(t.function.parameters.properties || {}).join(", ");
    return `- ${t.function.name}(${props})`;
  }).join("\n");

  const planSystem =
    `${system}\n\n# FALLBACK MODE\n` +
    `the native tool interface is unavailable. reply with ONLY compact json of the form:\n` +
    `{"actions":[{"tool":"tool_name","args":{...}}],"reply":"short answer"}\n` +
    `use an empty actions array if this is just a question, and put your answer in "reply".\n` +
    `tools:\n${toolList}`;

  let raw;
  try {
    raw = await callAI("genius", [
      { role: "system", content: planSystem.slice(0, 14000) },
      { role: "user", content: String(prompt || "").slice(0, 1500) },
    ], 0.2, 700);
  } catch {
    return { text: "", actions: [], undo: [] };
  }

  const match = String(raw || "").match(/\{[\s\S]*\}/);
  let plan = null;
  if (match) {
    try { plan = JSON.parse(match[0]); } catch {}
  }
  if (!plan || typeof plan !== "object") {
    return { text: String(raw || "").trim(), actions: [], undo: [] };
  }

  const actions = [];
  const undo = [];
  const notes = [];
  const list = Array.isArray(plan.actions) ? plan.actions.slice(0, 12) : [];
  for (const item of list) {
    const name = item?.tool || item?.name;
    const args = item?.args || item?.arguments || {};
    if (!name) continue;
    const out = await runTool(name, args, { guild, member });
    if (out.ok) {
      if (out.summary) actions.push(out.summary);
      if (out.undo?.length) undo.push(...out.undo);
    } else {
      notes.push(`failed ${name}: ${out.error}`);
    }
  }

  let text = String(plan.reply || "").trim();
  if (!text && actions.length) text = `done — ${actions.slice(0, 8).join("; ")}`;
  if (!text && notes.length) text = notes.slice(0, 3).join("\n");
  return { text, actions, undo };
}

async function undoLastRun({ client, guild, state }) {
  const run = state.lastRun(client, guild.id);
  if (!run) {
    return { ok: false, lines: ["nothing to undo — i haven't changed anything recently."] };
  }
  const lines = [];
  const reversed = [...run.undo].reverse();
  for (const action of reversed) {
    try {
      const out = await undoAction(guild, action);
      lines.push(out.ok ? `undid: ${out.summary}` : `couldn't undo: ${out.summary}`);
    } catch (err) {
      lines.push(`couldn't undo: ${String(err.message || err).slice(0, 150)}`);
    }
  }
  state.markUndone(client, guild.id, run.id);
  return { ok: true, run, lines };
}

module.exports = { runAgent, undoLastRun, looksLikeChangeRequest, MAX_ROUNDS, MAX_TOOL_CALLS };
