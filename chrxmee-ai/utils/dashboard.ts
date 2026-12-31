// utils/dashboard.ts
// Discord OAuth2 read-only server dashboard mounted on the bot's Express app.

import crypto from "node:crypto";
import { rateLimit } from "express-rate-limit";
import type { CookieOptions, Express, Request, Response } from "express";
import type { Pool, QueryResultRow } from "pg";
import type { Client } from "discord.js";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 500;

interface DashboardGuild {
  id: string;
  name: string;
  icon: string | null;
}

interface DashboardSession {
  userId: string;
  username: string;
  guilds: DashboardGuild[];
  expiresAt: number;
}

interface Row extends QueryResultRow {
  [column: string]: any;
}

const sessions = new Map<string, DashboardSession>();
const oauthStates = new Map<string, number>();

const authLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
});
const dashboardRequestLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Cache-Control": "no-store",
};

const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#080d19;color:#e6ecf7;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
a{color:#a5b4fc;text-decoration:none}
a:hover{text-decoration:underline}
.wrap{max-width:1040px;margin:0 auto;padding:32px 20px 64px}
.top{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:28px}
.brand{font-size:20px;font-weight:700;color:#f8fafc}
.nav{display:flex;flex-wrap:wrap;gap:14px;font-size:14px}
h1{font-size:28px;margin:0 0 8px}
h2{font-size:17px;margin:22px 0 8px}
.card,.item{display:block;background:#111a2e;border:1px solid #24314f;border-radius:14px;padding:18px}
.card:hover{border-color:#6366f1;text-decoration:none}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px}
.pills{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 20px}
.pill{background:#17223b;border:1px solid #2c3b5d;border-radius:9px;padding:7px 12px;color:#cbd5e1;font-size:14px}
.pill.active{border-color:#818cf8;color:#c7d2fe}
.section{background:#0d1424;border:1px solid #1e2a45;border-radius:16px;padding:22px}
.item{margin-top:10px}
.muted{color:#94a3b8}
.small{font-size:12px;color:#7c8aa5;margin:6px 0 0}
.pre{white-space:pre-wrap;margin:8px 0 0;color:#cbd5e1}
.btn{display:inline-block;background:#4f46e5;color:#fff;border-radius:9px;padding:9px 15px;font-weight:600}
.btn:hover{text-decoration:none;background:#4338ca}
code{background:#17223b;border-radius:6px;padding:1px 5px;font-size:13px}
.error{color:#fca5a5}
`;

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
};

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

function formatDate(value: unknown): string {
  const date = value ? new Date(value as string | number | Date) : null;
  if (!date || Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
}

function cookieValue(req: Request, name: string): string | null {
  const cookies = String(req.headers.cookie || "").split(";");
  const item = cookies.find((cookie) => cookie.trim().startsWith(`${name}=`));
  if (!item) return null;
  try {
    return decodeURIComponent(item.trim().slice(name.length + 1));
  } catch {
    return null;
  }
}

function saveEntry<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.size >= MAX_ENTRIES && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function applySecurityHeaders(res: Response): void {
  res.set(SECURITY_HEADERS);
}

function sendHtml(res: Response, status: number, html: string): void {
  applySecurityHeaders(res);
  res.status(status).type("html").send(html);
}

function redirect(res: Response, location: string): void {
  applySecurityHeaders(res);
  res.redirect(location);
}

function page(title: string, content: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Chrxmee</title><style>${STYLE}</style></head><body><main class="wrap"><header class="top"><a class="brand" href="/dashboard">Chrxmee AI</a><nav class="nav"><a href="/dashboard">Servers</a><a href="/auth/logout">Log out</a></nav></header>${content}</main></body></html>`;
}

function sessionFrom(req: Request, res: Response, secureCookie: boolean): DashboardSession | null {
  const id = cookieValue(req, "chrxmee_session");
  const session = id ? sessions.get(id) : undefined;
  if (!session || session.expiresAt <= Date.now()) {
    if (id) sessions.delete(id);
    res.clearCookie("chrxmee_session", { httpOnly: true, sameSite: "lax", secure: secureCookie, path: "/" });
    return null;
  }
  session.expiresAt = Date.now() + SESSION_TTL_MS;
  return session;
}

interface DiscordTokenResponse {
  access_token?: string;
}

interface DiscordUserResponse {
  id: string;
  username: string;
  global_name?: string | null;
}

interface DiscordGuildResponse {
  id: string;
  name?: string;
  icon?: string | null;
  permissions?: string;
}

export function mountDashboard(app: Express, client: Client, pool: Pool): void {
  const origin = (): string => String(process.env.DASHBOARD_BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, "");
  const redirectUri = (): string => process.env.DASHBOARD_REDIRECT_URI || `${origin()}/auth/callback`;
  const secureCookie = process.env.NODE_ENV === "production" || redirectUri().startsWith("https://");
  const cookieOptions = (maxAge: number): CookieOptions => ({
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookie,
    maxAge,
    path: "/",
  });

  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "no-referrer");
    next();
  });

  app.get("/auth/login", authLimiter, (req, res) => {
    if (!process.env.CLIENT_ID || !process.env.CLIENT_SECRET) {
      res.status(503).type("text").send("Dashboard OAuth is not configured.");
      return;
    }
    const state = crypto.randomBytes(24).toString("hex");
    saveEntry(oauthStates, state, Date.now() + STATE_TTL_MS);
    res.cookie("chrxmee_oauth_state", state, cookieOptions(STATE_TTL_MS));
    const params = new URLSearchParams({
      client_id: process.env.CLIENT_ID,
      redirect_uri: redirectUri(),
      response_type: "code",
      scope: "identify guilds",
      state,
    });
    redirect(res, `https://discord.com/oauth2/authorize?${params}`);
  });

  app.get("/auth/callback", authLimiter, async (req, res) => {
    const state = String(req.query.state || "");
    const expectedState = cookieValue(req, "chrxmee_oauth_state");
    const expiresAt = oauthStates.get(state);
    oauthStates.delete(state);
    res.clearCookie("chrxmee_oauth_state", { httpOnly: true, sameSite: "lax", secure: secureCookie, path: "/" });
    if (!state || state !== expectedState || !expiresAt || expiresAt <= Date.now()) {
      res.status(400).type("text").send("Invalid or expired OAuth state.");
      return;
    }
    if (typeof req.query.code !== "string") {
      res.status(400).type("text").send("Discord did not return an authorization code.");
      return;
    }
    try {
      const tokenResponse = await fetch("https://discord.com/api/v10/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: process.env.CLIENT_ID || "",
          client_secret: process.env.CLIENT_SECRET || "",
          grant_type: "authorization_code",
          code: req.query.code,
          redirect_uri: redirectUri(),
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!tokenResponse.ok) throw new Error(`OAuth token exchange failed (${tokenResponse.status})`);
      const token = (await tokenResponse.json()) as DiscordTokenResponse;
      if (!token.access_token) throw new Error("OAuth token response was missing an access token");
      const authHeaders = { Authorization: `Bearer ${token.access_token}` };
      const [userResponse, guildResponse] = await Promise.all([
        fetch("https://discord.com/api/v10/users/@me", { headers: authHeaders, signal: AbortSignal.timeout(10000) }),
        fetch("https://discord.com/api/v10/users/@me/guilds", { headers: authHeaders, signal: AbortSignal.timeout(10000) }),
      ]);
      if (!userResponse.ok || !guildResponse.ok) throw new Error("Discord profile request failed.");
      const user = (await userResponse.json()) as DiscordUserResponse;
      const guilds = (await guildResponse.json()) as unknown;
      const manageableGuilds: DashboardGuild[] = (Array.isArray(guilds) ? (guilds as DiscordGuildResponse[]) : [])
        .filter((guild) => {
          try {
            return (BigInt(guild.permissions ?? "0") & 0x20n) === 0x20n;
          } catch {
            return false;
          }
        })
        .map(({ id, name, icon }) => ({ id: String(id), name: String(name || "Server"), icon: icon || null }));
      const sessionId = crypto.randomBytes(32).toString("hex");
      saveEntry(sessions, sessionId, {
        userId: user.id,
        username: user.global_name || user.username,
        guilds: manageableGuilds,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      res.cookie("chrxmee_session", sessionId, cookieOptions(SESSION_TTL_MS));
      redirect(res, "/dashboard");
    } catch (error) {
      console.error("[dashboard] OAuth callback failed:", error instanceof Error ? error.message : String(error));
      res.status(502).type("text").send("Discord sign-in failed. Please try again.");
    }
  });

  app.get("/auth/logout", authLimiter, (req, res) => {
    const id = cookieValue(req, "chrxmee_session");
    if (id) sessions.delete(id);
    res.clearCookie("chrxmee_session", { httpOnly: true, sameSite: "lax", secure: secureCookie, path: "/" });
    redirect(res, "/");
  });

  app.get("/dashboard", dashboardRequestLimiter, (req, res) => {
    const session = sessionFrom(req, res, secureCookie);
    if (!session) {
      sendHtml(res, 200, page("Dashboard",
        '<h1>Server dashboard</h1><p class="muted">Sign in with Discord to view servers where you have Manage Server.</p><p><a class="btn" href="/auth/login">Continue with Discord</a></p>'));
      return;
    }
    const visibleGuilds = session.guilds.filter((guild) => client.guilds.cache.has(guild.id));
    const cards = visibleGuilds.map((guild) =>
      `<a class="card" href="/dashboard/${encodeURIComponent(guild.id)}/staff"><h2>${escapeHtml(guild.name)}</h2><p class="muted">Open server dashboard</p></a>`
    ).join("");
    sendHtml(res, 200, page("Your servers",
      `<h1>Your servers</h1><p class="muted">Signed in as ${escapeHtml(session.username)}. Servers require Manage Server permission.</p><section class="grid">${cards || '<p class="muted">No manageable servers found where the bot is present.</p>'}</section>`));
  });

  app.get("/dashboard/:guildId/:section", dashboardRequestLimiter, async (req, res) => {
    const session = sessionFrom(req, res, secureCookie);
    if (!session) {
      redirect(res, "/auth/login");
      return;
    }
    const { guildId, section } = req.params;
    const guild = session.guilds.find((item) => item.id === guildId);
    if (!guild || !client.guilds.cache.has(guildId)) {
      sendHtml(res, 403, page("Forbidden", '<h1>Not available</h1><p>This server is not available to your account or the bot.</p>'));
      return;
    }
    const sections = ["staff", "protection", "logs", "casino"];
    if (!sections.includes(section)) {
      sendHtml(res, 404, page("Not found", '<h1>Unknown dashboard section</h1><p class="muted">Pick a section from the navigation.</p>'));
      return;
    }
    const links = sections
      .map((item) => `<a class="pill${section === item ? " active" : ""}" href="/dashboard/${encodeURIComponent(guildId)}/${item}">${item}</a>`)
      .join("");
    let rows = "";
    try {
      if (section === "staff") {
        const [settings, leaderboard, leaves, checks, infractions, promotions] = await Promise.all([
          pool.query<Row>("SELECT staff_role_id, points_per_msg, points_per_mod, staff_cooldown_sec FROM guild_settings WHERE guild_id = $1", [guildId]),
          pool.query<Row>("SELECT user_id, points FROM staff_points WHERE guild_id = $1 ORDER BY points DESC LIMIT 20", [guildId]),
          pool.query<Row>("SELECT user_id, type, reason, start_date, end_date, status FROM loa_requests WHERE guild_id = $1 AND status IN ('PENDING', 'APPROVED') AND end_date > NOW() ORDER BY created_at DESC LIMIT 20", [guildId]),
          pool.query<Row>(`SELECT c.id, c.channel_id, c.end_time, COUNT(r.id)::integer AS responses
            FROM activity_checks c LEFT JOIN activity_check_responses r ON r.activity_check_id = c.id
            WHERE c.guild_id = $1 AND c.status = 'ACTIVE' AND c.end_time > NOW()
            GROUP BY c.id ORDER BY c.created_at DESC LIMIT 10`, [guildId]),
          pool.query<Row>("SELECT user_id, issuer_id, infraction_type, reason, created_at FROM staff_infractions WHERE guild_id = $1 ORDER BY created_at DESC LIMIT 10", [guildId]),
          pool.query<Row>("SELECT user_id, issuer_id, role_id, reason, created_at FROM staff_promotions WHERE guild_id = $1 ORDER BY created_at DESC LIMIT 10", [guildId]),
        ]);
        const config: Row = settings.rows[0] || {};
        const pointsList = leaderboard.rows.map((row) =>
          `<p class="item"><strong>${escapeHtml(row.points)} points</strong> · ${escapeHtml(row.user_id)}</p>`
        ).join("") || "<p class=\"muted\">No points awarded yet.</p>";
        const leaveList = leaves.rows.map((row) =>
          `<p class="item"><strong>${escapeHtml(row.status)} ${escapeHtml(row.type)}</strong> · ${escapeHtml(row.user_id)} · ends ${escapeHtml(formatDate(row.end_date))}<br>${escapeHtml(row.reason)}</p>`
        ).join("") || "<p class=\"muted\">No active or pending leave requests.</p>";
        const checkList = checks.rows.map((row) =>
          `<p class="item">#${escapeHtml(row.id)} in ${escapeHtml(row.channel_id)} · ${escapeHtml(row.responses)} responses · ends ${escapeHtml(formatDate(row.end_time))}</p>`
        ).join("") || "<p class=\"muted\">No active activity checks.</p>";
        const infractionList = infractions.rows.map((row) =>
          `<p class="item">${escapeHtml(row.infraction_type)} · ${escapeHtml(row.user_id)} · issued by ${escapeHtml(row.issuer_id)} · ${escapeHtml(row.reason)} <span class="small">${escapeHtml(formatDate(row.created_at))}</span></p>`
        ).join("") || "<p class=\"muted\">No infractions recorded.</p>";
        const promotionList = promotions.rows.map((row) =>
          `<p class="item">${escapeHtml(row.user_id)} received role ${escapeHtml(row.role_id)} · issued by ${escapeHtml(row.issuer_id)} · ${escapeHtml(row.reason)} <span class="small">${escapeHtml(formatDate(row.created_at))}</span></p>`
        ).join("") || "<p class=\"muted\">No promotions recorded.</p>";
        rows =
          `<p>Staff role: ${config.staff_role_id ? `<code>${escapeHtml(config.staff_role_id)}</code>` : "Not configured"} · Message points: ${escapeHtml(Number(config.points_per_msg ?? 1))} · Moderation points: ${escapeHtml(Number(config.points_per_mod ?? 5))} · Cooldown: ${escapeHtml(Number(config.staff_cooldown_sec ?? 60))}s</p>` +
          `<h2>Staff points</h2>${pointsList}` +
          `<h2>Active LOA requests</h2>${leaveList}` +
          `<h2>Activity checks</h2>${checkList}` +
          `<h2>Recent infractions</h2>${infractionList}` +
          `<h2>Recent promotions</h2>${promotionList}`;
      } else if (section === "protection") {
        const [settings, history, actions] = await Promise.all([
          pool.query<Row>("SELECT ping_protection_enabled, ping_protected_users, ping_protected_roles, ping_ignored_users, ping_ignored_roles, ping_ignored_channels, ping_max_mentions, ping_moderation_rules, ping_moderation_window_hours, ping_history_retention_days, ping_retain_leaver_history, log_channel_id FROM guild_settings WHERE guild_id = $1", [guildId]),
          pool.query<Row>("SELECT actor_id, target_id, channel_id, created_at FROM ping_history WHERE guild_id = $1 ORDER BY created_at DESC LIMIT 20", [guildId]),
          pool.query<Row>("SELECT actor_id, target_id, details, created_at FROM audit_logs WHERE guild_id = $1 AND event_type = 'ping_moderation_action' ORDER BY created_at DESC, id DESC LIMIT 20", [guildId]),
        ]);
        const config: Row = settings.rows[0] || {};
        const rules = Array.isArray(config.ping_moderation_rules) ? config.ping_moderation_rules : [];
        const historyList = history.rows.map((item) =>
          `<p class="item">${escapeHtml(item.actor_id)} pinged ${escapeHtml(item.target_id)} · ${escapeHtml(formatDate(item.created_at))}</p>`
        ).join("") || "<p class=\"muted\">No recent ping violations.</p>";
        const actionList = actions.rows.map((item) =>
          `<p class="item">${escapeHtml(item.details)} · actor ${escapeHtml(item.actor_id || "unknown")} · target ${escapeHtml(item.target_id || "—")} · ${escapeHtml(formatDate(item.created_at))}</p>`
        ).join("") || "<p class=\"muted\">No ping-moderation actions.</p>";
        rows =
          `<p>Ping protection: <strong>${config.ping_protection_enabled ? "Enabled" : "Disabled"}</strong> · Mention timeout threshold: ${escapeHtml(Number(config.ping_max_mentions ?? 5))} · Protected users: ${escapeHtml((config.ping_protected_users || []).length)} · Protected roles: ${escapeHtml((config.ping_protected_roles || []).length)} · Ignored users/roles/channels: ${escapeHtml((config.ping_ignored_users || []).length)}/${escapeHtml((config.ping_ignored_roles || []).length)}/${escapeHtml((config.ping_ignored_channels || []).length)} · Log channel: ${escapeHtml(config.log_channel_id || "Not configured")}</p>` +
          `<p>Escalation window: ${escapeHtml(Number(config.ping_moderation_window_hours ?? 168))} hours · History retention: ${escapeHtml(Number(config.ping_history_retention_days ?? 84))} days · Retain leaver history: ${config.ping_retain_leaver_history ? "Yes" : "No"}</p>` +
          `<p>Escalation rules: <code>${escapeHtml(JSON.stringify(rules))}</code></p>` +
          `<h2>Recent protected pings</h2>${historyList}` +
          `<h2>Recent moderation actions</h2>${actionList}`;
      } else if (section === "logs") {
        const result = await pool.query<Row>(
          "SELECT event_type, actor_id, target_id, channel_id, details, created_at FROM audit_logs WHERE guild_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200",
          [guildId]
        );
        rows = `<div class="space">${result.rows.map((entry) =>
          `<article class="item"><h2>${escapeHtml(entry.event_type)} · ${escapeHtml(formatDate(entry.created_at))}</h2><p class="pre">${escapeHtml(entry.details)}</p><p class="small">Actor ${escapeHtml(entry.actor_id || "unknown")} · Target ${escapeHtml(entry.target_id || "—")} · Channel ${escapeHtml(entry.channel_id || "—")}</p></article>`
        ).join("") || "<p class=\"muted\">No audit events recorded.</p>"}</div>`;
      } else if (section === "casino") {
        rows = '<p>Coinflip, slots, and blackjack use the bot\'s existing PostgreSQL wallet through <code>/games gamble</code>. Wallet balances are user-wide, not scoped to one server; balances are not shown here.</p><p class="muted">Games: <code>/games gamble balance</code>, <code>/games gamble slots</code>, <code>/games gamble coinflip</code>, <code>/games gamble blackjack</code>, <code>/games duel</code>, <code>/games connect-four</code>.</p>';
      }
      sendHtml(res, 200, page(`${guild.name} · ${section}`,
        `<h1>${escapeHtml(guild.name)}</h1><nav class="pills">${links}</nav><section class="section">${rows}</section>`));
    } catch (error) {
      console.error("[dashboard] page query failed:", error instanceof Error ? error.message : String(error));
      sendHtml(res, 500, page("Error", `<h1>${escapeHtml(guild.name)}</h1><p class="error">Dashboard data could not be loaded.</p>`));
    }
  });
}
