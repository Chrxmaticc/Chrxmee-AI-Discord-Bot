"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "./md";
import { MODE_LIST, MODEL_LIST } from "@/lib/personality";

type Tab = "chat" | "team" | "bots" | "approvals" | "activity" | "github" | "email" | "memory";

interface Bot {
  id: string;
  name: string;
  emoji?: string;
  mode: string;
  model: string;
  customPrompt?: string;
  repo?: string;
  branch?: string;
  tools?: string[];
  emailTo?: string;
  schedule?: string;
  instruction?: string;
  enabled?: boolean;
  lastReply?: string;
  lastModel?: string;
  lastProvider?: string;
  lastRun?: number;
  lastError?: string | null;
}

interface Step { tool: string; args: string; result: string }

interface ChatMsg {
  kind: "user" | "bot" | "team";
  text: string;
  botName?: string;
  botEmoji?: string;
  model?: string;
  steps?: Step[];
  images?: string[];
  results?: { name: string; reply: string; images?: string[]; steps?: Step[]; model?: string; provider?: string; error?: string; task?: string }[];
  error?: boolean;
  pending?: boolean;
}

const FEATURES = [
  { key: "kilo", label: "Kilo free models", ok: true },
  { key: "openrouter", label: "OpenRouter fallback" },
  { key: "groq", label: "Groq fallback" },
  { key: "navy", label: "Navy fallback" },
  { key: "openai", label: "OpenAI fallback" },
  { key: "githubOauth", label: "GitHub sign-in" },
  { key: "githubPat", label: "GitHub token env" },
  { key: "emailSend", label: "Send email (Resend)" },
  { key: "emailInbound", label: "Read email (inbound)" },
  { key: "database", label: "Postgres save" },
  { key: "cron", label: "Cron jobs" },
] as const;

const TOOL_LABELS: Record<string, string> = {
  web_search: "web search",
  fetch_url: "read a page",
  generate_image: "make images",
  repo_tree: "list repo files",
  repo_read_file: "read repo files",
  repo_write_file: "write files + commit",
  repo_list_commits: "see commits",
  repo_issues: "read issues",
  repo_create_issue: "open issues",
  send_email: "send email (needs your OK)",
  list_email: "read inbox",
  remember: "remember facts",
  delegate_task: "hand work to another bot",
};
const DEFAULT_TOOLS = ["web_search", "fetch_url", "repo_tree", "repo_read_file", "remember"];

async function api(path: string, opts: RequestInit = {}) {
  const res = await fetch(path, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `http ${res.status}`);
  return data;
}

export default function Page() {
  const [status, setStatus] = useState<any>(null);
  const [pw, setPw] = useState("");
  const [loginErr, setLoginErr] = useState("");
  const [tab, setTab] = useState<Tab>("chat");
  const [sideOpen, setSideOpen] = useState(false);

  const [bots, setBots] = useState<Bot[]>([]);
  const [toolNames, setToolNames] = useState<string[]>(Object.keys(TOOL_LABELS));
  const [activeBot, setActiveBot] = useState<string>("");

  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [modeOverride, setModeOverride] = useState(""); // "" = bot's own mode
  const [modelOverride, setModelOverride] = useState(""); // "" = bot's own model
  const [strategy, setStrategy] = useState<"single" | "parallel" | "team">("single");
  const chatEnd = useRef<HTMLDivElement>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const s = await api("/api/status");
      setStatus(s);
      return s;
    } catch {
      setStatus({ locked: true });
      return null;
    }
  }, []);

  const refreshBots = useCallback(async () => {
    try {
      const d = await api("/api/bots");
      setBots(d.bots || []);
      setToolNames(d.toolNames || []);
      setActiveBot(d.activeBot || "");
    } catch {}
  }, []);

  useEffect(() => {
    refreshStatus().then((s) => {
      if (s && !s.locked) refreshBots();
    });
  }, [refreshStatus, refreshBots]);

  const bot = useMemo(() => bots.find((b) => b.id === activeBot) || bots[0] || null, [bots, activeBot]);

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, tab]);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setLoginErr("");
    try {
      await api("/api/login", { method: "POST", body: JSON.stringify({ password: pw }) });
      setPw("");
      await refreshStatus();
      await refreshBots();
    } catch (err: any) {
      setLoginErr(err.message || "login failed");
    }
  }

  async function logout() {
    await api("/api/login", { method: "DELETE" }).catch(() => {});
    await refreshStatus();
  }

  function newChat() {
    setMessages([]);
    setInput("");
    setTab("chat");
    setSideOpen(false);
    if (bot) {
      api("/api/bots", { method: "PATCH", body: JSON.stringify({ id: bot.id, action: "clearHistory" }) }).catch(() => {});
    }
  }

  async function pickBot(id: string) {
    setActiveBot(id);
    setMessages([]);
    setTab("chat");
    setSideOpen(false);
    api("/api/bots", { method: "PATCH", body: JSON.stringify({ activeBot: id }) }).catch(() => {});
  }

  async function send(textOverride?: string) {
    const text = (textOverride ?? input).trim();
    if (!text || busy) return;
    if (!bots.length) {
      setTab("bots");
      return;
    }
    if (strategy !== "single" && bots.filter((b) => b.enabled !== false).length === 0) {
      setTab("bots");
      return;
    }
    setInput("");
    setBusy(true);
    const userMsg: ChatMsg = { kind: "user", text };
    const pending: ChatMsg = { kind: strategy === "single" ? "bot" : "team", text: "", pending: true };
    setMessages((m) => [...m, userMsg, pending]);

    try {
      if (strategy === "single") {
        if (!bot) throw new Error("no bot selected");
        const r = await api("/api/chat", {
          method: "POST",
          body: JSON.stringify({ botId: bot.id, prompt: text, ...(modeOverride ? { mode: modeOverride } : {}), ...(modelOverride ? { model: modelOverride } : {}) }),
        });
        setMessages((m) => [
          ...m.slice(0, -1),
          { kind: "bot", text: r.reply, botName: r.bot?.name || bot.name, botEmoji: bot.emoji, model: r.model, steps: r.steps, images: r.images },
        ]);
        refreshBots();
      } else {
        const r = await api("/api/team/run", { method: "POST", body: JSON.stringify({ prompt: text, strategy: strategy === "team" ? "team" : "parallel" }) });
        if (strategy === "team") {
          const plan: any[] = r.plan || [];
          const results = (r.results || []).map((x: any) => ({ ...x, task: plan.find((p) => p.botId === x.botId)?.task }));
          setMessages((m) => [...m.slice(0, -1), { kind: "team", text: r.final, results }]);
        } else {
          setMessages((m) => [...m.slice(0, -1), { kind: "team", text: "", results: r.results || [] }]);
        }
        refreshBots();
      }
    } catch (err: any) {
      setMessages((m) => [...m.slice(0, -1), { kind: "bot", text: `bruh it broke — ${err.message || "request failed"}`, botName: bot?.name, botEmoji: bot?.emoji, error: true }]);
    } finally {
      setBusy(false);
    }
  }

  function onKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  // ── render gates ──────────────────────────────────────
  if (!status) {
    return (
      <div className="lock">
        <div className="box">
          <img src="/chromed.png" alt="chromed" />
          <h1>chromed</h1>
          <p>loading…</p>
        </div>
      </div>
    );
  }

  if (status.locked) {
    return (
      <div className="lock">
        <form className="box" onSubmit={login}>
          <img src="/chromed.png" alt="chromed" />
          <h1>chromed <span className="tag-beta">BETA</span></h1>
          <p>this beta is locked. enter the password.</p>
          <div className="field">
            <input className="inp" type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="beta password" autoFocus />
          </div>
          {loginErr && <p className="err">{loginErr}</p>}
          <button className="btn pri" style={{ width: "100%", justifyContent: "center" }} type="submit">unlock</button>
        </form>
      </div>
    );
  }

  const nav: { key: Tab; label: string; ic: string }[] = [
    { key: "chat", label: "Chat", ic: "💬" },
    { key: "team", label: "Team mode", ic: "🧠" },
    { key: "bots", label: "Bots", ic: "🤖" },
    { key: "approvals", label: "Approvals", ic: "✉️" },
    { key: "activity", label: "Activity", ic: "⚡" },
    { key: "github", label: "GitHub sync", ic: "🐙" },
    { key: "email", label: "Email", ic: "📬" },
    { key: "memory", label: "Memory", ic: "🧩" },
  ];

  return (
    <div className="app">
      <aside className={`side ${sideOpen ? "open" : ""}`}>
        <div className="brand">
          <img src="/chromed.png" alt="chromed" />
          <div>
            <b>chromed</b>
            <small>ai · beta · unlimited</small>
          </div>
        </div>
        <div className="nav">
          <button className="on" onClick={newChat}><span className="ic">＋</span> New chat</button>
          {nav.slice(1).map((n) => (
            <button key={n.key} className={tab === n.key ? "on" : ""} onClick={() => { setTab(n.key); setSideOpen(false); }}>
              <span className="ic">{n.ic}</span> {n.label}
            </button>
          ))}
        </div>
        <div className="side-sec">
          <span>Your bots ({bots.length})</span>
          <button onClick={() => { setTab("bots"); setSideOpen(false); }}>+ add</button>
        </div>
        <div className="botlist">
          {bots.length === 0 && <div className="dim" style={{ padding: "6px 10px", fontSize: 13 }}>no bots yet. hit + add.</div>}
          {bots.map((b) => (
            <button key={b.id} className={`botitem ${bot?.id === b.id && tab === "chat" ? "on" : ""}`} onClick={() => pickBot(b.id)}>
              <span className="av">{b.emoji || "🤖"}</span>
              <span style={{ minWidth: 0, flex: 1 }}>
                <span className="nm" style={{ display: "block" }}>{b.name}</span>
                <span className="sub" style={{ display: "block" }}>{b.model} · {b.mode}</span>
              </span>
              <span className={`dot ${b.enabled === false ? "off" : ""}`} title={b.enabled === false ? "off" : "on"} />
            </button>
          ))}
        </div>
        <div className="side-foot">
          <a href="/public/index.html" target="_blank" rel="noreferrer">old site ↗</a>
          <a href="https://github.com/Chrxmaticc" target="_blank" rel="noreferrer">github ↗</a>
        </div>
      </aside>
      {sideOpen && <div className="scrim" onClick={() => setSideOpen(false)} />}

      <div className="main">
        <header className="top">
          <button className="menu-btn" onClick={() => setSideOpen(true)}>☰</button>
          <div className="tname">
            {tab === "chat" ? (
              <><span>{bot ? `${bot.emoji || "🤖"} ${bot.name}` : "chromed"}</span> <span className="tag-beta">BETA</span></>
            ) : (
              <span>{nav.find((n) => n.key === tab)?.label}</span>
            )}
          </div>
          <div className="sp" />
          {tab === "chat" && (
            <>
              <button className="pill" onClick={() => setTab("bots")} title="Bot settings">⚙ {bot ? "settings" : "make a bot"}</button>
              <button className="pill" onClick={logout} title="Lock the beta">🔒</button>
            </>
          )}
        </header>

        {tab === "chat" && (
          <>
            <div className="chat">
              <div className="chat-inner">
                {messages.length === 0 && (
                  <div className="hero">
                    <img className="logo" src="/chromed.png" alt="chromed" />
                    <h1>yo. it&apos;s <em>chromed</em>.</h1>
                    <p>ask anything. it has web search, your github, email, images, and a whole team of bots that work at the same time. free, no tiers, no limits. this is beta — stuff might break.</p>
                    <div className="chips">
                      {[
                        "explain how dave protocol works in voice chat",
                        "write a tweet about my bot, make it unhinged",
                        "check my latest github commits and roast them",
                        "draft a welcome email for my discord server",
                      ].map((c) => (
                        <button key={c} onClick={() => send(c)}>{c}</button>
                      ))}
                    </div>
                  </div>
                )}
                {messages.map((m, i) => (
                  <MessageView key={i} m={m} bot={bot} />
                ))}
                <div ref={chatEnd} />
              </div>
            </div>
            <div className="composer-wrap">
              <div className="composer">
                <textarea
                  rows={1}
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value);
                    e.target.style.height = "auto";
                    e.target.style.height = Math.min(180, e.target.scrollHeight) + "px";
                  }}
                  onKeyDown={onKey}
                  placeholder={bot ? `message ${bot.name}…` : "make a bot first…"}
                />
                <div className="row">
                  <select className="sel" value={strategy} onChange={(e) => setStrategy(e.target.value as any)} title="How the prompt is handled">
                    <option value="single">👤 {bot?.name || "One bot"}</option>
                    <option value="parallel">👥 All bots at once</option>
                    <option value="team">🧠 Team mode (split + merge)</option>
                  </select>
                  {strategy === "single" && (
                    <>
                      <select className="sel" value={modeOverride} onChange={(e) => setModeOverride(e.target.value)} title="Mode">
                        <option value="">mode: {bot?.mode || "default"}</option>
                        {MODE_LIST.map((mo) => <option key={mo.key} value={mo.key}>{mo.label}</option>)}
                      </select>
                      <select className="sel" value={modelOverride} onChange={(e) => setModelOverride(e.target.value)} title="Model">
                        <option value="">model: {bot?.model || "auto"}</option>
                        {MODEL_LIST.map((mo) => <option key={mo.key} value={mo.key}>{mo.label}</option>)}
                      </select>
                    </>
                  )}
                  <button className="send" onClick={() => send()} disabled={busy || !input.trim()} title="Send">↑</button>
                </div>
              </div>
              <div className="hint">chromed can make mistakes. email sends wait for your OK. repo writes need the write tool on the bot.</div>
            </div>
          </>
        )}

        {tab === "team" && (
          <div className="page">
            <div className="page-inner">
              <h2>Team mode</h2>
              <p className="lead">Every enabled bot gets the same prompt and works at the same time. &quot;Split + merge&quot; makes a planner hand parts to the right bots, then chromed merges the answers into one.</p>
              <TeamPanel bots={bots} onSent={() => setTab("chat")} />
            </div>
          </div>
        )}
        {tab === "bots" && <BotsPanel bots={bots} toolNames={toolNames} activeBot={activeBot} status={status} onRefresh={refreshBots} onPick={pickBot} />}
        {tab === "approvals" && <ApprovalsPanel />}
        {tab === "activity" && <ActivityPanel />}
        {tab === "github" && <GithubPanel bots={bots} onRefresh={refreshBots} refreshStatus={refreshStatus} status={status} />}
        {tab === "email" && <EmailPanel status={status} refreshStatus={refreshStatus} />}
        {tab === "memory" && <MemoryPanel />}
      </div>
    </div>
  );
}

/* ── chat message ─────────────────────────────────────── */

function Steps({ steps }: { steps: Step[] }) {
  if (!steps?.length) return null;
  return (
    <details className="steps">
      <summary>⚙ {steps.length} tool call{steps.length > 1 ? "s" : ""}</summary>
      <ol>
        {steps.map((s, i) => (
          <li key={i}>
            <code>{s.tool}</code> {s.args && s.args !== "{}" ? <span className="dim">({s.args.slice(0, 140)})</span> : null}
            <pre>{s.result.slice(0, 400)}</pre>
          </li>
        ))}
      </ol>
    </details>
  );
}

function Images({ images }: { images?: string[] }) {
  if (!images?.length) return null;
  return (
    <div className="imgs">
      {images.map((u, i) => (
        <a key={i} href={u} target="_blank" rel="noreferrer"><img src={u} alt="generated" loading="lazy" /></a>
      ))}
    </div>
  );
}

function MessageView({ m, bot }: { m: ChatMsg; bot: Bot | null }) {
  if (m.kind === "user") {
    return (
      <div className="msg user">
        <div className="bub">{m.text}</div>
      </div>
    );
  }
  if (m.kind === "team") {
    const running = m.pending;
    return (
      <div className="msg bot">
        <div className="av">🧠</div>
        <div className="col">
          <div className="who"><span>team</span></div>
          {running && (
            <div className="bub">
              <span className="thinking"><i /><i /><i /></span> <span className="dim" style={{ marginLeft: 8 }}>the bots are all working on it…</span>
            </div>
          )}
          {!running && m.text && <div className="bub"><Markdown text={m.text} /></div>}
          {!running && m.results && m.results.length > 0 && (
            <div className="sub-bots">
              {m.results.map((r, i) => (
                <details key={i} className="sub-bot" open={r.error ? false : true}>
                  <summary className="h">
                    <span>{r.error ? "⚠️" : "🤖"}</span> {r.name || "bot"}
                    {r.model ? <span className="tag">{r.model.split("/").pop()}</span> : null}
                    {r.task ? <span className="task" title={r.task}>— {r.task}</span> : <span className="task" />}
                  </summary>
                  <div className="bd">
                    <Markdown text={r.reply || ""} />
                    <Images images={r.images} />
                    <Steps steps={r.steps || []} />
                  </div>
                </details>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }
  // bot
  return (
    <div className="msg bot">
      <div className="av">{m.botEmoji || "🤖"}</div>
      <div className="col">
        <div className="who">
          <span>{m.botName || bot?.name || "chromed"}</span>
          {m.model && <span className="mdl">{m.model.split("/").pop()}</span>}
        </div>
        {m.pending ? (
          <div className="bub"><span className="thinking"><i /><i /><i /></span> <span className="dim" style={{ marginLeft: 8 }}>thinking…</span></div>
        ) : (
          <div className="bub" style={m.error ? { color: "var(--red)" } : undefined}>
            <Markdown text={m.text} />
          </div>
        )}
        {!m.pending && <Images images={m.images} />}
        {!m.pending && <Steps steps={m.steps || []} />}
      </div>
    </div>
  );
}

/* ── team panel ───────────────────────────────────────── */

function TeamPanel({ bots, onSent }: { bots: Bot[]; onSent: () => void }) {
  const [prompt, setPrompt] = useState("");
  const [strategy, setStrategy] = useState<"parallel" | "team">("team");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<any[]>([]);
  const [final, setFinal] = useState("");
  const [err, setErr] = useState("");
  const enabled = bots.filter((b) => b.enabled !== false);

  async function go(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setErr("");
    setResults([]);
    setFinal("");
    try {
      const r = await api("/api/team/run", { method: "POST", body: JSON.stringify({ prompt, strategy }) });
      setResults(r.results || []);
      setFinal(r.final || "");
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form className="card" onSubmit={go}>
        <h3>🚀 Run the team</h3>
        <div className="desc">{enabled.length} bot{enabled.length === 1 ? "" : "s"} enabled. They all work at once.</div>
        <textarea className="inp" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="e.g. look at my repo, find the bugs, and draft a release email" />
        <div className="rowflex" style={{ marginTop: 10 }}>
          <label className="chk on"><input type="radio" checked={strategy === "team"} onChange={() => setStrategy("team")} /> Split + merge (planner assigns bots)</label>
          <label className="chk"><input type="radio" checked={strategy === "parallel"} onChange={() => setStrategy("parallel")} /> Everyone answers the same prompt</label>
          <button className="btn pri" style={{ marginLeft: "auto" }} disabled={busy || !prompt.trim() || !enabled.length}>{busy ? "working…" : "run team"}</button>
        </div>
      </form>
      {err && <div className="card err">{err}</div>}
      {busy && <div className="card"><span className="thinking"><i /><i /><i /></span> <span className="dim" style={{ marginLeft: 8 }}>the team is working…</span></div>}
      {final && (
        <div className="card">
          <h3>🧠 Merged answer</h3>
          <div className="bub"><Markdown text={final} /></div>
        </div>
      )}
      {results.map((r, i) => (
        <div className="card" key={i}>
          <h3>{r.error ? "⚠️" : "🤖"} {r.name} {r.model && <span className="tag">{r.model.split("/").pop()}</span>}</h3>
          <div className="bub"><Markdown text={r.reply || ""} /></div>
          <Images images={r.images} />
          <Steps steps={r.steps || []} />
        </div>
      ))}
    </>
  );
}

/* ── bots panel ───────────────────────────────────────── */

const EMPTY_BOT = { name: "", emoji: "🤖", mode: "insane", model: "auto", customPrompt: "", repo: "", branch: "", tools: DEFAULT_TOOLS as string[], emailTo: "", schedule: "", instruction: "", enabled: true };

function BotsPanel({ bots, toolNames, activeBot, onRefresh, onPick }: { bots: Bot[]; toolNames: string[]; activeBot: string; status: any; onRefresh: () => void; onPick: (id: string) => void }) {
  const [editing, setEditing] = useState<any>(null);
  const [err, setErr] = useState("");
  const [repos, setRepos] = useState<any[]>([]);
  const [hasGh, setHasGh] = useState(false);

  useEffect(() => {
    api("/api/github").then((d) => { setRepos(d.repos || []); setHasGh(Boolean(d.connected)); }).catch(() => {});
  }, []);

  function startNew() {
    setErr("");
    setEditing({ ...EMPTY_BOT, tools: [...DEFAULT_TOOLS] });
  }

  async function save() {
    if (!editing.name?.trim()) { setErr("give the bot a name"); return; }
    setErr("");
    try {
      if (editing.id) await api("/api/bots", { method: "PATCH", body: JSON.stringify(editing) });
      else await api("/api/bots", { method: "POST", body: JSON.stringify(editing) });
      setEditing(null);
      onRefresh();
    } catch (e: any) {
      setErr(e.message);
    }
  }

  async function del(id: string, name: string) {
    if (!confirm(`delete ${name}?`)) return;
    await api("/api/bots", { method: "DELETE", body: JSON.stringify({ id }) }).catch(() => {});
    onRefresh();
  }

  async function toggleEnabled(b: Bot) {
    await api("/api/bots", { method: "PATCH", body: JSON.stringify({ id: b.id, enabled: b.enabled === false }) }).catch(() => {});
    onRefresh();
  }

  const set = (k: string, v: any) => setEditing((e: any) => ({ ...e, [k]: v }));
  const toggleTool = (t: string) =>
    setEditing((e: any) => ({ ...e, tools: e.tools.includes(t) ? e.tools.filter((x: string) => x !== t) : [...e.tools, t] }));

  return (
    <div className="page">
      <div className="page-inner">
        <div className="rowflex" style={{ marginBottom: 10 }}>
          <div>
            <h2>Bots</h2>
            <p className="lead" style={{ marginBottom: 0 }}>Host as many Chromeds as you want. Each one has its own name, mode, model, tools, and job.</p>
          </div>
          <button className="btn pri" style={{ marginLeft: "auto" }} onClick={startNew}>＋ new bot</button>
        </div>

        <div className="list">
          {bots.map((b) => (
            <div className="item" key={b.id}>
              <span className="av" style={{ width: 34, height: 34, borderRadius: 10, background: "var(--panel-2)", display: "grid", placeItems: "center", fontSize: 18 }}>{b.emoji || "🤖"}</span>
              <div className="grow">
                <b>{b.name}</b> {activeBot === b.id && <span className="tag">active</span>} {b.enabled === false && <span className="tag">off</span>}
                <small>
                  {b.model} · {b.mode} · {(b.tools?.length ?? DEFAULT_TOOLS.length)} tools
                  {b.repo ? ` · ${b.repo}` : ""}
                  {b.schedule ? ` · ${b.schedule}` : ""}
                  {b.lastRun ? ` · ran ${new Date(b.lastRun).toLocaleString()}` : ""}
                </small>
                {b.lastError && <small className="err">last error: {b.lastError}</small>}
              </div>
              <button className="btn sm" onClick={() => onPick(b.id)}>chat</button>
              <button className="btn sm" onClick={() => toggleEnabled(b)}>{b.enabled === false ? "on" : "off"}</button>
              <button className="btn sm" onClick={() => { setErr(""); setEditing({ ...b, tools: b.tools?.length ? b.tools : [...DEFAULT_TOOLS] }); }}>edit</button>
              <button className="btn sm danger" onClick={() => del(b.id, b.name)}>×</button>
            </div>
          ))}
        </div>
        {bot_placeholder(bots)}
        <div style={{ marginTop: 16 }}><StatusStrip status={status} /></div>

        {editing && (
          <div className="card" style={{ marginTop: 16, borderColor: "rgba(117,144,220,.45)" }}>
            <h3>{editing.id ? `✏️ edit ${editing.name}` : "✨ new bot"}</h3>
            <div className="grid3">
              <div className="field">
                <label>name *</label>
                <input className="inp" value={editing.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Chromed" />
              </div>
              <div className="field">
                <label>emoji</label>
                <input className="inp" value={editing.emoji} onChange={(e) => set("emoji", e.target.value)} placeholder="🤖" />
              </div>
              <div className="field">
                <label>model</label>
                <select className="inp" value={editing.model} onChange={(e) => set("model", e.target.value)}>
                  <option value="auto">Auto — picks per prompt</option>
                  {MODEL_LIST.map((mo) => <option key={mo.key} value={mo.key}>{mo.label} — {mo.blurb}</option>)}
                </select>
              </div>
            </div>
            <div className="field">
              <label>mode (how it talks)</label>
              <div className="rowflex">
                {MODE_LIST.map((mo) => (
                  <label key={mo.key} className={`chk ${editing.mode === mo.key ? "on" : ""}`}>
                    <input type="radio" checked={editing.mode === mo.key} onChange={() => set("mode", mo.key)} /> {mo.label}
                  </label>
                ))}
              </div>
            </div>
            <div className="field">
              <label>custom instructions (optional) — add skills, rules, a persona on top of Chromed</label>
              <textarea className="inp" rows={3} value={editing.customPrompt} onChange={(e) => set("customPrompt", e.target.value)} placeholder="e.g. you're the repo reviewer. read files before you answer. keep it short." />
            </div>
            <div className="field">
              <label>tools this bot can use</label>
              <div className="rowflex">
                {toolNames.map((t) => (
                  <label key={t} className={`chk ${editing.tools.includes(t) ? "on" : ""}`}>
                    <input type="checkbox" checked={editing.tools.includes(t)} onChange={() => toggleTool(t)} /> {TOOL_LABELS[t] || t}
                  </label>
                ))}
              </div>
            </div>
            <div className="grid2">
              <div className="field">
                <label>GitHub repo (owner/name)</label>
                {hasGh && repos.length > 0 ? (
                  <select className="inp" value={editing.repo} onChange={(e) => set("repo", e.target.value)}>
                    <option value="">— none —</option>
                    {repos.map((r) => <option key={r.full_name} value={r.full_name}>{r.full_name}</option>)}
                  </select>
                ) : (
                  <input className="inp" value={editing.repo} onChange={(e) => set("repo", e.target.value)} placeholder="Chrxmaticc/Chrxmee-AI-Discord-Bot" />
                )}
              </div>
              <div className="field">
                <label>branch (empty = default)</label>
                <input className="inp" value={editing.branch} onChange={(e) => set("branch", e.target.value)} placeholder="main" />
              </div>
            </div>
            <div className="grid2">
              <div className="field">
                <label>scheduled job</label>
                <select className="inp" value={editing.schedule} onChange={(e) => set("schedule", e.target.value)}>
                  <option value="">no schedule</option>
                  <option value="hourly">every hour</option>
                  <option value="daily">every day</option>
                  <option value="weekly">every week</option>
                </select>
              </div>
              <div className="field">
                <label>standing job (what it does on schedule)</label>
                <input className="inp" value={editing.instruction} onChange={(e) => set("instruction", e.target.value)} placeholder="e.g. check new commits and summarize issues" />
              </div>
            </div>
            {err && <div className="err" style={{ marginBottom: 8 }}>{err}</div>}
            <div className="rowflex end">
              <button className="btn" onClick={() => setEditing(null)}>cancel</button>
              <button className="btn pri" onClick={save}>save bot</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function bot_placeholder(bots: Bot[]) {
  return bots.length === 0 ? <div className="card empty" style={{ marginTop: 12 }}>no bots yet. hit <b>new bot</b>. chromed works best with a strong free model — Auto uses kilo first.</div> : null;
}

/* ── approvals ────────────────────────────────────────── */

function ApprovalsPanel() {
  const [items, setItems] = useState<any[]>([]);
  const [done, setDone] = useState("");
  const load = useCallback(() => api("/api/approvals").then((d) => setItems(d.approvals || [])).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);

  async function act(id: string, action: "approve" | "deny") {
    try {
      const r = await api("/api/approvals", { method: "POST", body: JSON.stringify({ id, action }) });
      setDone(action === "deny" ? "denied" : `email ${r.approval?.status === "sent" ? "sent ✓" : "failed: " + (r.approval?.error || "unknown")}`);
      load();
    } catch (e: any) {
      setDone(e.message);
    }
  }

  return (
    <div className="page">
      <div className="page-inner">
        <h2>Approvals</h2>
        <p className="lead">Bots can draft email, but nothing sends until you say OK here. This keeps an insane bot from mailing your boss.</p>
        {done && <div className="card">{done}</div>}
        <div className="list">
          {items.map((a) => (
            <div className="item" key={a.id} style={{ alignItems: "flex-start" }}>
              <span>✉️</span>
              <div className="grow">
                <b>{a.bot || "a bot"} wants to email {a.payload?.to}</b>
                <small>subject: {a.payload?.subject}</small>
                <pre>{a.payload?.text}</pre>
              </div>
              <button className="btn pri sm" onClick={() => act(a.id, "approve")}>approve + send</button>
              <button className="btn danger sm" onClick={() => act(a.id, "deny")}>deny</button>
            </div>
          ))}
        </div>
        {items.length === 0 && <div className="card empty">nothing waiting. when a bot uses send_email, it shows up here.</div>}
      </div>
    </div>
  );
}

/* ── activity ─────────────────────────────────────────── */

function ActivityPanel() {
  const [data, setData] = useState<any>({ activity: [], tasks: [], runs: [] });
  const load = useCallback(() => api("/api/activity").then(setData).catch(() => {}), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <div className="page">
      <div className="page-inner">
        <h2>Activity</h2>
        <p className="lead">Everything your bots did, newest first.</p>
        <div className="card">
          <h3>🕒 Live feed</h3>
          <div className="list">
            {(data.activity || []).map((x: any) => (
              <div className="item" key={x.id}>
                <span className={`tag`}>{x.kind}</span>
                <div className="grow"><b>{x.bot}</b> — {x.text}</div>
                <span className="dim mono" style={{ fontSize: 11 }}>{x.createdAt ? new Date(x.createdAt).toLocaleTimeString() : ""}</span>
              </div>
            ))}
            {(data.activity || []).length === 0 && <div className="empty">no activity yet.</div>}
          </div>
        </div>
        {(data.tasks || []).length > 0 && (
          <div className="card">
            <h3>📋 Bot hand-offs</h3>
            <div className="desc">One bot asked another to do something. If CRON_SECRET + a Postgres db are set, Vercel Cron runs these every 15 min. Without a db they run on the next cron in the same instance only.</div>
            <div className="list">
              {data.tasks.map((t: any) => (
                <div className="item" key={t.id} style={{ alignItems: "flex-start" }}>
                  <span className={`tag ${t.status === "done" ? "ok" : t.status === "failed" ? "err" : "warn"}`}>{t.status}</span>
                  <div className="grow">
                    <b>{t.botName}</b> ← {t.from}: {t.title}
                    {t.result && <pre>{t.result.slice(0, 600)}</pre>}
                    {t.error && <pre className="err">{t.error}</pre>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── github ───────────────────────────────────────────── */

function GithubPanel({ onRefresh, refreshStatus, status }: { bots: Bot[]; onRefresh: () => void; refreshStatus: () => Promise<any>; status: any }) {
  const [data, setData] = useState<any>(null);
  const [token, setToken] = useState("");
  const [msg, setMsg] = useState("");
  const [repoSel, setRepoSel] = useState("");
  const [q, setQ] = useState("");

  const load = useCallback(() => api("/api/github").then(setData).catch((e) => setMsg(e.message)), []);
  useEffect(() => {
    load();
    const u = new URLSearchParams(window.location.search);
    if (u.get("github") === "connected") setMsg("github connected ✓");
    else if (u.get("github")) setMsg(`github: ${u.get("github")} ${u.get("msg") || ""}`);
  }, [load]);

  async function connectOauth() {
    setMsg("");
    try {
      const r = await api("/api/github/start");
      window.location.href = r.url;
    } catch (e: any) {
      setMsg(e.message);
    }
  }

  async function savePat() {
    setMsg("");
    try {
      const r = await api("/api/github", { method: "POST", body: JSON.stringify({ token }) });
      setToken("");
      setMsg(`connected as ${r.login} ✓`);
      load();
      refreshStatus();
      onRefresh();
    } catch (e: any) {
      setMsg(e.message);
    }
  }

  async function disconnect() {
    await api("/api/github", { method: "DELETE" }).catch(() => {});
    load();
    refreshStatus();
    setMsg("disconnected");
  }

  async function setRepo(full: string) {
    setRepoSel(full);
    // Set the active bot's repo too (if a bot is active).
    if (!full) return;
    const b = status?.activeBot;
    if (b) await api("/api/bots", { method: "PATCH", body: JSON.stringify({ id: b, repo: full }) }).catch(() => {});
    onRefresh();
  }

  const repos = (data?.repos || []).filter((r: any) => !q || r.full_name.toLowerCase().includes(q.toLowerCase()));
  const connected = data?.connected || data?.env;

  return (
    <div className="page">
      <div className="page-inner">
        <h2>GitHub sync</h2>
        <p className="lead">Connect GitHub so bots can read your repos, list commits and issues, and commit file changes when you ask.</p>

        {msg && <div className="card">{msg}</div>}

        {!connected && (
          <div className="card">
            <h3>🔗 Connect</h3>
            <div className="desc">Use the sign-in button, or paste a fine-grained token with <b>Contents: read/write</b> (and Issues: read/write if bots should open issues).</div>
            <div className="rowflex" style={{ marginBottom: 12 }}>
              <button className="btn pri" onClick={connectOauth} disabled={!status?.features?.githubOauth}>Sign in with GitHub</button>
              {!status?.features?.githubOauth && <span className="dim">needs GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET on Vercel</span>}
            </div>
            <div className="rowflex">
              <input className="inp" style={{ flex: 1, minWidth: 220 }} type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="ghp_… or github_pat_…" />
              <button className="btn" onClick={savePat} disabled={!token.trim()}>save token</button>
            </div>
          </div>
        )}

        {connected && (
          <div className="card">
            <h3>✅ Connected as {data?.login}{data?.kind ? <span className="tag">{data.kind}</span> : null}</h3>
            <div className="rowflex">
              <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                <label>pick the repo bots work on by default</label>
                <input className="inp" value={q} onChange={(e) => setQ(e.target.value)} placeholder="filter repos…" />
              </div>
              {data?.kind === "oauth" && <button className="btn danger sm" onClick={disconnect} style={{ alignSelf: "end" }}>disconnect</button>}
            </div>
            {data?.error && <p className="err" style={{ marginTop: 8 }}>{data.error}</p>}
            <div className="list" style={{ marginTop: 12, maxHeight: 420, overflowY: "auto" }}>
              {repos.map((r: any) => (
                <div className="item" key={r.full_name}>
                  <div className="grow">
                    <b>{r.full_name}</b> {r.private && <span className="tag">private</span>}
                    <small>{r.description || "no description"} · {r.language || "—"} · {r.default_branch}</small>
                  </div>
                  <button className={`btn sm ${repoSel === r.full_name ? "pri" : ""}`} onClick={() => setRepo(r.full_name)}>{repoSel === r.full_name ? "selected ✓" : "use"}</button>
                </div>
              ))}
              {repos.length === 0 && <div className="empty">no repos found.</div>}
            </div>
          </div>
        )}

        <div className="card">
          <h3>🧰 What bots can do with a connected repo</h3>
          <div className="feat">
            <div>📂 list files</div><div>📄 read files</div><div>✏️ write files + commit</div><div>🧾 see recent commits</div><div>🐛 read open issues</div><div>➕ open new issues</div>
          </div>
          <div className="desc" style={{ marginTop: 10, marginBottom: 0 }}>A bot only gets the repo tools you tick on it in the Bots panel. Try: &quot;read my README and suggest 3 fixes&quot; or &quot;update the changelog with today&apos;s changes&quot;.</div>
        </div>
      </div>
    </div>
  );
}

/* ── email ────────────────────────────────────────────── */

function EmailPanel({ status, refreshStatus }: { status: any; refreshStatus: () => Promise<any> }) {
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  const [inbox, setInbox] = useState<any[]>([]);
  const load = useCallback(() => api("/api/email/inbox").then((d) => setInbox(d.emails || [])).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setMsg("");
    try {
      await api("/api/email/send", { method: "POST", body: JSON.stringify({ to, subject, text }) });
      setMsg("sent ✓");
      setSubject("");
      setText("");
    } catch (er: any) {
      setMsg(er.message);
    }
  }

  return (
    <div className="page">
      <div className="page-inner">
        <h2>Email</h2>
        <p className="lead">Bots can send email, but nothing goes out until you approve it. Click send for a direct email.</p>
        {!status?.features?.emailSend && (
          <div className="card warn">
            <h3>📮 Email is not set up yet</h3>
            <div className="desc" style={{ marginBottom: 0 }}>
              Add <span className="mono">RESEND_API_KEY</span> and <span className="mono">EMAIL_FROM</span> on Vercel (from resend.com → API Keys). Verify your domain in Resend to send to anyone. Without a domain, Resend only sends to your own signup email.
            </div>
          </div>
        )}
        <form className="card" onSubmit={send}>
          <h3>✉️ Send directly</h3>
          <div className="grid2">
            <div className="field"><label>to</label><input className="inp" value={to} onChange={(e) => setTo(e.target.value)} placeholder="someone@example.com" /></div>
            <div className="field"><label>subject</label><input className="inp" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="subject" /></div>
          </div>
          <div className="field"><label>message</label><textarea className="inp" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="write it…" /></div>
          {msg && <p style={{ marginBottom: 8 }}>{msg}</p>}
          <div className="rowflex end"><button className="btn pri" disabled={!to || !subject || !text}>send email</button></div>
        </form>

        <div className="card">
          <h3>📬 Incoming mail</h3>
          <div className="desc">To let bots read mail sent to a bot address: set <span className="mono">EMAIL_INBOUND_ADDRESS</span> on Vercel and point a Resend Inbound webhook (event <span className="mono">email.received</span>) to <span className="mono">/api/email/inbound</span>. Then ask a bot &quot;check my email&quot;.</div>
          {inbox.length === 0 && <div className="empty">no incoming mail yet.</div>}
          <div className="list">
            {inbox.map((m, i) => (
              <div className="item" key={i} style={{ alignItems: "flex-start" }}>
                <span>📩</span>
                <div className="grow"><b>{m.subject}</b><small>from {m.from}</small><pre>{m.preview}</pre></div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── memory ───────────────────────────────────────────── */

function MemoryPanel() {
  const [facts, setFacts] = useState<string[]>([]);
  const [fact, setFact] = useState("");
  const load = useCallback(() => api("/api/memory").then((d) => setFacts(d.facts || [])).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!fact.trim()) return;
    const d = await api("/api/memory", { method: "POST", body: JSON.stringify({ fact }) }).catch(() => null);
    if (d) setFacts(d.facts);
    setFact("");
  }
  async function del(f: string) {
    const d = await api("/api/memory", { method: "POST", body: JSON.stringify({ remove: f }) }).catch(() => null);
    if (d) setFacts(d.facts);
  }

  return (
    <div className="page">
      <div className="page-inner">
        <h2>Memory</h2>
        <p className="lead">Things chromed remembers about you. Bots add facts with the <span className="mono">remember</span> tool, and every bot reads this list.</p>
        <form className="card rowflex" onSubmit={add}>
          <input className="inp" style={{ flex: 1, minWidth: 220 }} value={fact} onChange={(e) => setFact(e.target.value)} placeholder="e.g. my name is Chrxmaticc. i host the bot on Vercel." />
          <button className="btn pri">remember</button>
        </form>
        <div className="list">
          {facts.map((f) => (
            <div className="item" key={f}>
              <span>🧩</span>
              <div className="grow">{f}</div>
              <button className="btn sm danger" onClick={() => del(f)}>×</button>
            </div>
          ))}
        </div>
        {facts.length === 0 && <div className="card empty">nothing saved yet.</div>}
      </div>
    </div>
  );
}

/* ── status strip (kept for the bots page footer) ─────── */

function StatusStrip({ status }: { status: any }) {
  const f = status?.features || {};
  return (
    <div className="card">
      <h3>🔌 Server setup</h3>
      <div className="feat">
        {FEATURES.map((x: any) => {
          const on = Boolean(f[x.key]);
          return (
            <div key={x.key}>
              <span className={on ? "ok" : "dim"}>{on ? "●" : "○"}</span> {x.label}
            </div>
          );
        })}
      </div>
    </div>
  );
}
