// cogs/agent/llm.js — tool-calling chat client for the server agent.
// Tries the free Kilo gateway models first, then Groq / Navy.

const { getKiloFreeModels, getKiloCap, cleanModelOutput, extractTextToolCalls, MODELS } = require("../../tools");

const KILO_URL = "https://api.kilo.ai/api/gateway/chat/completions";
const KILO_HEADERS = {
  accept: "application/json",
  "content-type": "application/json",
  origin: "https://api.kilo.ai",
  referer: "https://api.kilo.ai/",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
};

function parseMessage(data, knownNames) {
  const choice = (data?.choices || [])[0] || {};
  const message = choice.message || {};
  const nativeCalls = Array.isArray(message.tool_calls) && message.tool_calls.length
    ? message.tool_calls
    : [];
  const raw = typeof message.content === "string" ? message.content : "";
  // Some Kilo free models print tool calls as text: <|tool_call:start|>name="x" <parameter=k>v</parameter> <|tool_call:end|>
  const textParsed = extractTextToolCalls(raw.replace(/ thinking[\s\S]*?<\/think>/g, ""), knownNames);
  const content = cleanModelOutput(textParsed.content);
  const toolCalls = nativeCalls.length ? nativeCalls : textParsed.toolCalls;
  return { content, toolCalls };
}

async function agentChat(messages, { tools = [], temperature = 0.3, maxTokens = 1024 } = {}) {
  const attempts = [];
  const knownNames = tools.map((t) => t.function?.name).filter(Boolean);

  let chain = [];
  try { chain = await getKiloFreeModels(); } catch {}
  if (!Array.isArray(chain) || !chain.length) chain = ["kilo-auto/free"];

  for (const model of chain) {
    const cap = getKiloCap(model) || 8192;
    const safeMax = Math.max(256, Math.min(maxTokens || 1024, cap));
    try {
      const body = { model, messages, stream: false, temperature, max_tokens: safeMax };
      if (tools.length) {
        body.tools = tools;
        body.tool_choice = "auto";
      }
      const res = await fetch(KILO_URL, {
        method: "POST",
        headers: KILO_HEADERS,
        body: JSON.stringify(body),
      });
      if (res.status === 429) { attempts.push(`${model}: rate-limited`); continue; }
      if (!res.ok) { attempts.push(`${model}: http ${res.status}`); continue; }
      const data = await res.json();
      const parsed = parseMessage(data, knownNames);
      if (parsed.toolCalls.length || (parsed.content && parsed.content.length > 1)) {
        return { content: parsed.content, toolCalls: parsed.toolCalls, model };
      }
      attempts.push(`${model}: empty`);
    } catch (err) {
      attempts.push(`${model}: ${String(err.message || err).slice(0, 60)}`);
    }
  }

  for (const key of ["agent", "genius"]) {
    const model = MODELS[key];
    if (!model) continue;
    for (const provider of model.providers) {
      const apiKey = process.env[provider.keyEnv];
      if (!apiKey) continue;
      try {
        const body = {
          model: provider.id,
          messages,
          temperature,
          max_tokens: Math.max(256, maxTokens || 1024),
        };
        if (tools.length) {
          body.tools = tools;
          body.tool_choice = "auto";
        }
        const res = await fetch(provider.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
        });
        if (!res.ok) { attempts.push(`${provider.name}: http ${res.status}`); continue; }
        const data = await res.json();
        const parsed = parseMessage(data, knownNames);
        if (parsed.toolCalls.length || (parsed.content && parsed.content.length > 1)) {
          return { content: parsed.content, toolCalls: parsed.toolCalls, model: `${provider.name}/${provider.id}` };
        }
        attempts.push(`${provider.name}: empty`);
      } catch (err) {
        attempts.push(`${provider.name}: ${String(err.message || err).slice(0, 60)}`);
      }
    }
  }

  throw new Error(`agent model failed — ${attempts.join(" | ").slice(0, 400)}`);
}

module.exports = { agentChat };
