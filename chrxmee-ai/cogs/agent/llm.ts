// cogs/agent/llm.ts — tool-calling chat client for the server agent.
// Tries the free Kilo gateway models first, then Groq / Navy.

import type {
  AgentChatMessage,
  AgentChatOptions,
  AgentChatResult,
  AgentToolCall,
} from "./types";

interface SharedToolsModule {
  getKiloFreeModels(): Promise<string[]>;
  getKiloCap(model: string): number | null | undefined;
  cleanModelOutput(text: string): string;
  MODELS: Record<string, { providers: Array<{ name: string; id: string; url: string; keyEnv: string }> }>;
}

const { getKiloFreeModels, getKiloCap, cleanModelOutput, MODELS } = require("../../tools") as SharedToolsModule;

const KILO_URL = "https://api.kilo.ai/api/gateway/chat/completions";
const KILO_HEADERS = {
  accept: "application/json",
  "content-type": "application/json",
  origin: "https://api.kilo.ai",
  referer: "https://api.kilo.ai/",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
};

interface RawChatResponse {
  choices?: Array<{
    message?: {
      content?: unknown;
      tool_calls?: AgentToolCall[];
    };
  }>;
}

function parseMessage(data: unknown): { content: string; toolCalls: AgentToolCall[] } {
  const payload = data as RawChatResponse | null | undefined;
  const choice = (payload?.choices || [])[0] || {};
  const message = choice.message || {};
  const toolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length
    ? message.tool_calls
    : [];
  let content = typeof message.content === "string" ? message.content : "";
  content = cleanModelOutput(content.replace(/<think>[\s\S]*?<\/think>/g, ""));
  return { content, toolCalls };
}

export async function agentChat(
  messages: AgentChatMessage[],
  { tools = [], temperature = 0.3, maxTokens = 1024 }: AgentChatOptions = {}
): Promise<AgentChatResult> {
  const attempts: string[] = [];

  let chain: string[] = [];
  try { chain = await getKiloFreeModels(); } catch {}
  if (!Array.isArray(chain) || !chain.length) chain = ["kilo-auto/free"];

  for (const model of chain) {
    const cap = getKiloCap(model) || 8192;
    const safeMax = Math.max(256, Math.min(maxTokens || 1024, cap));
    try {
      const body: Record<string, unknown> = { model, messages, stream: false, temperature, max_tokens: safeMax };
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
      const data: unknown = await res.json();
      const parsed = parseMessage(data);
      if (parsed.toolCalls.length || (parsed.content && parsed.content.length > 1)) {
        return { content: parsed.content, toolCalls: parsed.toolCalls, model };
      }
      attempts.push(`${model}: empty`);
    } catch (err) {
      attempts.push(`${model}: ${String((err as Error)?.message || err).slice(0, 60)}`);
    }
  }

  for (const key of ["agent", "genius"]) {
    const model = MODELS[key];
    if (!model) continue;
    for (const provider of model.providers) {
      const apiKey = process.env[provider.keyEnv];
      if (!apiKey) continue;
      try {
        const body: Record<string, unknown> = {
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
        const data: unknown = await res.json();
        const parsed = parseMessage(data);
        if (parsed.toolCalls.length || (parsed.content && parsed.content.length > 1)) {
          return { content: parsed.content, toolCalls: parsed.toolCalls, model: `${provider.name}/${provider.id}` };
        }
        attempts.push(`${provider.name}: empty`);
      } catch (err) {
        attempts.push(`${provider.name}: ${String((err as Error)?.message || err).slice(0, 60)}`);
      }
    }
  }

  throw new Error(`agent model failed — ${attempts.join(" | ").slice(0, 400)}`);
}
