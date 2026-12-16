// cogs/agent/runner.js — model + tool loop, live final reply, plus undo.

const { agentChat } = require("./llm");
const {
  AGENT_TOOLS,
  runTool,
  undoAction,
  buildAgentSystemPrompt,
  buildAgentPersonaPrompt,
} = require("./tools");

const MAX_ROUNDS = 6;
const MAX_TOOL_CALLS = 24;

/* natural-language undo: "undo what I said" — shared by /agent ai and chat pings */
const UNDO_RE = /^\s*(?:yo\s+)?(?:chromed[,\s]+)?(?:please\s+)?(?:undo|revert|roll\s*back)(?:\s+(?:what\s+i\s+(?:said|did|asked)|that|it|this|everything|the\s+last(?:\s+(?:change|fix|thing|one|edit))?|last(?:\s+(?:change|fix|thing|one|edit))?|my\s+last\s+\w+))?(?:\s+please)?[\s.!,]*$/i;

/* loaded lazily so events/messageCreate.js can lazy-require this file without a cycle */
function getCallAI() {
  try {
    return require("../../events/messageCreate").callAI || null;
  } catch {
    return null;
  }
}

/* chromed's full basic prompt (same one the normal /ai chat uses) */
function getBasicPrompt() {
  try {
    const mc = require("../../events/messageCreate");
    if (typeof mc.buildSystemPrompt === "function") {
      return mc.buildSystemPrompt("agent", "unfiltered", "", "", false, null);
    }
  } catch {}
  return "";
}

function doneLine(actions) {
  return `done — ${actions.slice(0, 8).join("; ")}${actions.length > 8 ? ` (+${actions.length - 8} more)` : ""}`;
}

/* live AI final reply: same chromed persona, generated from what actually happened */
async function writeLiveReply({ prompt, actions, results = [], notes = [] }) {
  const callAI = getCallAI();
  if (!callAI || !actions.length) return "";
  try {
    const system =
      `${buildAgentPersonaPrompt()}\n\n# FINAL REPLY\n` +
      "you already ran the tools and changed the server. write ONLY chromed's short reply to the user now: 1-3 lowercase sentences in your voice saying what actually happened. do not mention tool names, json or long ids. use a custom emoji if it fits.";
    const lines = [`what changed: ${actions.slice(0, 12).join("; ")}`];
    if (notes.length) lines.push(`what failed: ${notes.slice(0, 6).join("; ")}`);
    if (results.length) lines.push(`details: ${results.slice(-6).join(" | ").slice(0, 1000)}`);
    const user =
      `user asked: ${String(prompt || "").slice(0, 500)}\n` +
      `${lines.join("\n")}\n` +
      "write chromed's reply now.";
    const text = await callAI(
      "agent",
      [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      0.75,
      300
    );
    return String(text || "").trim().slice(0, 1500);
  } catch {
    return "";
  }
}

async function runAgent({ guild, member, prompt, verified = false, onProgress }) {
  const cleanPrompt = String(prompt || "").slice(0, 1500);
  const system = buildAgentSystemPrompt(guild, member, {
    verified: Boolean(verified),
    basicPrompt: getBasicPrompt(),
  });
  const messages = [
    { role: "system", content: system },
    { role: "user", content: cleanPrompt },
  ];

  const actions = [];
  const undo = [];
  const results = [];
  let finalText = "";
  let toolCallsUsed = 0;
  let modelError = null;

  const emit = () => {
    if (typeof onProgress !== "function") return;
    try {
      onProgress({ actions: [...actions], results: [...results], undoCount: undo.length });
    } catch {}
  };

  for (let round = 0; round < MAX_ROUNDS; round++) {
    let res;
    try {
      res = await agentChat(messages, { tools: AGENT_TOOLS, temperature: 0.4, maxTokens: 1024 });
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
        emit();
      }
      continue;
    }

    finalText = (res.content || "").trim();
    break;
  }

  /* the model ran tools but never wrote a final message: let the live ai say it in chromed's voice */
  if (!finalText && actions.length) {
    const notes = results.filter(r => String(r).startsWith("failed "));
    finalText = await writeLiveReply({ prompt: cleanPrompt, actions, results, notes });
    if (!finalText) finalText = doneLine(actions);
  }

  /* the model answered without calling any tool on a change request:
     ask for a json plan instead and run that */
  if (!actions.length && !undo.length && !modelError && looksLikeChangeRequest(prompt)) {
    const fallback = await fallbackPlan({ system, prompt: cleanPrompt, guild, member, onProgress });
    if (fallback.actions.length || fallback.text) {
      let text = fallback.text;
      if (!text && fallback.actions.length) {
        text = await writeLiveReply({
          prompt: cleanPrompt,
          actions: fallback.actions,
          results: fallback.results || [],
          notes: fallback.notes || [],
        });
      }
      if (!text) {
        text = fallback.actions.length ? doneLine(fallback.actions) : (finalText || "nothing changed.");
      }
      return {
        text,
        actions: fallback.actions,
        undo: fallback.undo,
      };
    }
  }

  if (!finalText && !actions.length && modelError) {
    const fallback = await fallbackPlan({ system, prompt: cleanPrompt, guild, member, onProgress });
    if (fallback.text || fallback.actions.length) {
      let text = fallback.text;
      if (!text && fallback.actions.length) {
        text = await writeLiveReply({
          prompt: cleanPrompt,
          actions: fallback.actions,
          results: fallback.results || [],
          notes: fallback.notes || [],
        });
      }
      return {
        text: text || (fallback.actions.length ? doneLine(fallback.actions) : "nothing changed."),
        actions: fallback.actions,
        undo: fallback.undo,
      };
    }
    throw modelError;
  }

  if (!finalText) finalText = "nothing changed.";
  return { text: finalText, actions, undo };
}

/* rough check: does the prompt ask for a server change? */
const CHANGE_RE = /\b(change|rename|create|make|add|delete|remove|set|move|edit|update|give|take|assign|kick|ban|unban|timeout|mute|unmute|nickname|purge|clear|lock|unlock|hide|show|invite|slowmode|nsfw|allow|deny|disable|enable|turn|put|switch|revert|undo|reset|wipe|fix|organize|reorganize|setup|archive|unarchive|pin|unpin|restrict|permit|grant|revoke|sort|reorder|swap|bump|bring|under|below|above|higher|lower|position)\b/i;

function looksLikeChangeRequest(prompt) {
  return CHANGE_RE.test(String(prompt || ""));
}

/* fallback when providers reject the native tool schema: ask for a json plan instead */
async function fallbackPlan({ system, prompt, guild, member, onProgress } = {}) {
  const callAI = getCallAI();
  if (!callAI) return { text: "", actions: [], undo: [], results: [], notes: [] };

  const toolList = AGENT_TOOLS.map(t => {
    const props = Object.keys(t.function.parameters.properties || {}).join(", ");
    return `- ${t.function.name}(${props})`;
  }).join("\n");

  const rawSystem = String(system || "");
  const ctxAt = rawSystem.indexOf("SERVER CONTEXT:");
  const head = ctxAt >= 0 ? rawSystem.slice(0, ctxAt) : rawSystem;
  const serverCtx = ctxAt >= 0 ? rawSystem.slice(ctxAt) : "";
  const fallbackBlock =
    `\n\n# FALLBACK MODE\n` +
    `the native tool interface is unavailable. reply with ONLY compact json of the form:\n` +
    `{"actions":[{"tool":"tool_name","args":{...}}],"reply":"short answer in chromed's voice"}\n` +
    `if the user asked to change, move, create, edit or delete anything on the server, actions MUST NOT be empty — pick the right tool and args from the server context.\n` +
    `use an empty actions array only if this is just a question, and put your answer in "reply".\n` +
    `tools:\n${toolList}`;
  const budget = Math.max(2500, 22000 - head.length - fallbackBlock.length);
  const planPrompt = `${head}\n\n${serverCtx.slice(0, budget)}${fallbackBlock}`.slice(0, 24000);

  let raw;
  try {
    raw = await callAI("genius", [
      { role: "system", content: planPrompt },
      { role: "user", content: String(prompt || "").slice(0, 1500) },
    ], 0.3, 700);
  } catch {
    return { text: "", actions: [], undo: [], results: [], notes: [] };
  }

  const match = String(raw || "").match(/\{[\s\S]*\}/);
  let plan = null;
  if (match) {
    try { plan = JSON.parse(match[0]); } catch {}
  }
  if (!plan || typeof plan !== "object") {
    return { text: String(raw || "").trim(), actions: [], undo: [], results: [], notes: [] };
  }

  const actions = [];
  const undo = [];
  const notes = [];
  const results = [];
  const list = Array.isArray(plan.actions) ? plan.actions.slice(0, 12) : [];
  for (const item of list) {
    const name = item?.tool || item?.name;
    const args = item?.args || item?.arguments || {};
    if (!name) continue;
    const out = await runTool(name, args, { guild, member });
    if (out.ok) {
      if (out.summary) actions.push(out.summary);
      if (out.undo?.length) undo.push(...out.undo);
      results.push(out.summary || out.result);
    } else {
      notes.push(`failed ${name}: ${out.error}`);
    }
    if (typeof onProgress === "function") {
      try { onProgress({ actions: [...actions], results: [...results] }); } catch {}
    }
  }

  let text = String(plan.reply || "").trim();
  if (!text && actions.length) {
    text = await writeLiveReply({ prompt, actions, results, notes });
  }
  if (!text && actions.length) text = doneLine(actions);
  if (!text && notes.length) text = notes.slice(0, 3).join("\n");
  return { text, actions, undo, results, notes };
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

module.exports = {
  runAgent,
  undoLastRun,
  writeLiveReply,
  looksLikeChangeRequest,
  UNDO_RE,
  MAX_ROUNDS,
  MAX_TOOL_CALLS,
};
