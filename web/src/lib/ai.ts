// Model gateway. Order: Kilo free models → OpenRouter → Groq → Navy → OpenAI.
// Kilo is the same free gateway the Discord bot uses and needs no key.

export type ChatMsg =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ToolDef {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatResult {
  content: string;
  tool_calls: ToolCall[];
  model: string;
  provider: string;
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const KILO_URL = "https://api.kilo.ai/api/gateway/chat/completions";
const KILO_MODELS_URL = "https://kilo.ai/api/gateway/models";
const KILO_FALLBACK = ["kilo-auto/free", "stepfun/step-5-preview-free"];

type KiloCache = { ids: string[]; at: number };
const g = globalThis as unknown as { __kilo?: KiloCache };
const kiloCache: KiloCache = (g.__kilo ||= { ids: KILO_FALLBACK, at: 0 });

async function kiloModels(): Promise<string[]> {
  if (Date.now() - kiloCache.at < 30 * 60 * 1000 && kiloCache.ids.length && kiloCache.at) return kiloCache.ids;
  try {
    const res = await fetch(KILO_MODELS_URL, {
      headers: { accept: "application/json", origin: "https://api.kilo.ai", referer: "https://api.kilo.ai/", "user-agent": UA },
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const json: any = await res.json();
      const list: any[] = Array.isArray(json) ? json : json.data || json.models || [];
      const free = list
        .filter((m) => m?.isFree === true && (!m.supported_parameters || m.supported_parameters.includes("tools")))
        .sort((a, b) => (a.preferredIndex ?? 99) - (b.preferredIndex ?? 99));
      const ids = free.map((m) => m.id || m.canonical_slug).filter(Boolean);
      if (ids.length) {
        kiloCache.ids = [...new Set([...ids.slice(0, 4), ...KILO_FALLBACK])];
        kiloCache.at = Date.now();
      }
    }
  } catch {
    kiloCache.at = Date.now();
  }
  return kiloCache.ids;
}

function stripThink(s: string) {
  return s.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<think>[\s\S]*$/g, "").trim();
}

interface Endpoint {
  name: string;
  url: string;
  key?: string;
  model: string;
  headers?: Record<string, string>;
}

// Each nickname maps to a chain of models. The first few fit the nickname; the rest are fallbacks.
const CHAINS: Record<string, { openrouter?: string; groq?: string; openai?: string; navy?: string; kiloFirst?: boolean }[]> = {
  genius: [
    { openrouter: "deepseek/deepseek-chat", groq: "openai/gpt-oss-120b", openai: "gpt-4.1", kiloFirst: true },
    { openrouter: "google/gemini-2.0-flash-001", groq: "llama-3.3-70b-versatile", navy: "gpt-4.1" },
    { kiloFirst: true },
  ],
  thinker: [
    { openrouter: "deepseek/deepseek-r1", groq: "openai/gpt-oss-120b", openai: "o4-mini", kiloFirst: true },
    { openrouter: "deepseek/deepseek-chat", navy: "gpt-4.1" },
    { kiloFirst: true },
  ],
  speedster: [
    { openrouter: "meta-llama/llama-3.3-70b-instruct", groq: "openai/gpt-oss-20b", kiloFirst: true },
    { openrouter: "google/gemini-2.0-flash-001", navy: "gpt-4.1-mini" },
    { kiloFirst: true },
  ],
  creative: [
    { openrouter: "qwen/qwen-2.5-72b-instruct", groq: "qwen/qwen3-32b", kiloFirst: true },
    { openrouter: "deepseek/deepseek-chat", navy: "gpt-4.1" },
    { kiloFirst: true },
  ],
  efficient: [
    { openrouter: "google/gemini-2.0-flash-lite-001", groq: "openai/gpt-oss-20b", kiloFirst: true },
    { kiloFirst: true },
  ],
  auto: [
    { openrouter: "deepseek/deepseek-chat", groq: "openai/gpt-70b-versatile", kiloFirst: true },
    { kiloFirst: true },
  ],
};

async function kiloEndpoints(tools: ToolDef[] | undefined): Promise<Endpoint[]> {
  const ids = await kiloModels();
  return ids.map((id) => ({
    name: `kilo:${id}`,
    url: KILO_URL,
    model: id,
    headers: { origin: "https://api.kilo.ai", referer: "https://api.kilo.ai/", "user-agent": UA },
    // kilo supports tools; flag kept via closure below
    ...(tools ? {} : {}),
  }));
}

async function tryEndpoint(ep: Endpoint, messages: ChatMsg[], opts: { temperature: number; maxTokens: number; tools?: ToolDef[] }): Promise<ChatResult> {
  const body: Record<string, unknown> = {
    model: ep.model,
    messages,
    temperature: opts.temperature,
    max_tokens: opts.maxTokens,
  };
  if (opts.tools?.length) {
    body.tools = opts.tools;
    body.tool_choice = "auto";
  }
  const res = await fetch(ep.url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(ep.key ? { authorization: `Bearer ${ep.key}` } : {}), ...ep.headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ep.name.startsWith("kilo:") ? 25000 : 45000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${ep.name} http ${res.status} ${text.slice(0, 120)}`);
  }
  const data: any = await res.json();
  const msg = data.choices?.[0]?.message || {};
  const content = stripThink(String(msg.content || ""));
  const tool_calls: ToolCall[] = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  if (!content && !tool_calls.length) throw new Error(`${ep.name} empty (${data.choices?.[0]?.finish_reason})`);
  return { content, tool_calls, model: data.model || ep.model, provider: ep.name.split(":")[0] };
}

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
  tools?: ToolDef[];
  /** Restrict to these providers (e.g. ["groq"]) for small utility calls. */
  only?: string[];
  /** Used by tool-calling; if the model emits tool calls, the caller handles looping. */
  stopOnToolCalls?: boolean;
}

export async function chat(modelKey: string, messages: ChatMsg[], opts: ChatOptions = {}): Promise<ChatResult> {
  const temperature = opts.temperature ?? 0.75;
  const maxTokens = opts.maxTokens ?? 1400;
  const chain = CHAINS[modelKey] || CHAINS.auto;
  const kilo = await kiloEndpoints(opts.tools);
  const errors: string[] = [];
  const allow = (p: string) => !opts.only || opts.only.includes(p);

  for (const row of chain) {
    const eps: Endpoint[] = [];
    if (row.kiloFirst && allow("kilo")) eps.push(...kilo);
    if (row.openrouter && process.env.OPENROUTER_API_KEY && allow("openrouter")) {
      eps.push({ name: "openrouter:" + row.openrouter, url: "https://openrouter.ai/api/v1/chat/completions", key: process.env.OPENROUTER_API_KEY, model: row.openrouter, headers: { "HTTP-Referer": process.env.APP_URL || "https://localhost", "X-Title": "Chromed" } });
    }
    if (row.groq && process.env.GROQ_API_KEY && allow("groq")) {
      eps.push({ name: "groq:" + row.groq, url: "https://api.groq.com/openai/v1/chat/completions", key: process.env.GROQ_API_KEY, model: row.groq });
    }
    if (row.navy && process.env.NAVY_API_KEY && allow("navy")) {
      eps.push({ name: "navy:" + row.navy, url: "https://api.navy/v1/chat/completions", key: process.env.NAVY_API_KEY, model: row.navy });
    }
    if (row.openai && process.env.OPENAI_API_KEY && allow("openai")) {
      eps.push({ name: "openai:" + row.openai, url: "https://api.openai.com/v1/chat/completions", key: process.env.OPENAI_API_KEY, model: row.openai });
    }
    if (!row.kiloFirst && allow("kilo")) eps.push(...kilo.slice(0, 2));

    for (const ep of eps) {
      try {
        return await tryEndpoint(ep, messages, { temperature, maxTokens, tools: opts.tools });
      } catch (e: any) {
        errors.push(e?.message || String(e));
      }
    }
  }
  throw new Error(`all models failed — ${errors.slice(0, 4).join(" | ") || "no provider keys set"}`);
}

/** Plain text completion (no tools). */
export async function ask(modelKey: string, system: string, user: string, opts: ChatOptions = {}): Promise<string> {
  const r = await chat(modelKey, [
    { role: "system", content: system },
    { role: "user", content: user },
  ], opts);
  return r.content;
}

/** Image URL. Pollinations works with no key (same as the bot). */
export function imageUrl(prompt: string, width = 1024, height = 1024) {
  const seed = Math.floor(Math.random() * 1e6);
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${width}&height=${height}&seed=${seed}&nologo=true`;
}
