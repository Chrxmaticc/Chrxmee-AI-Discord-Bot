const crypto = require("crypto");
const { rateLimit } = require("express-rate-limit");

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 500;
const sessions = new Map();
const oauthStates = new Map();
const dashboardRequestLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function cookieValue(req, name) {
  const cookies = String(req.headers.cookie || "").split(";");
  const item = cookies.find((cookie) => cookie.trim().startsWith(`${name}=`));
  if (!item) return null;
  try {
    return decodeURIComponent(item.trim().slice(name.length + 1));
  } catch {
    return null;
  }
}

function saveEntry(map, key, value) {
  if (map.size >= MAX_ENTRIES && !map.has(key)) map.delete(map.keys().next().value);
  map.set(key, value);
}

function sessionFrom(req, res) {
  const id = cookieValue(req, "chrxmee_session");
  const session = id && sessions.get(id);
  if (!session || session.expiresAt <= Date.now()) {
    if (id) sessions.delete(id);
    res.clearCookie("chrxmee_session", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
    return null;
  }
  session.expiresAt = Date.now() + SESSION_TTL_MS;
  return session;
}

function page(title, content) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script src="https://cdn.tailwindcss.com"></script><title>${escapeHtml(title)} · Chrxmee</title></head><body class="min-h-screen bg-slate-950 text-slate-100"><main class="mx-auto max-w-5xl px-6 py-10"><header class="mb-8 flex items-center justify-between"><a class="text-xl font-bold" href="/dashboard">Chrxmee AI</a><nav class="flex gap-4 text-sm"><a class="text-indigo-300" href="/auth/logout">Log out</a></nav></header>${content}</main></body></html>`;
}

function mountDashboard(app, client, pool) {
  const origin = () => String(process.env.DASHBOARD_BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, "");
  const redirectUri = () => process.env.DASHBOARD_REDIRECT_URI || `${origin()}/auth/callback`;
  const secureCookie = process.env.NODE_ENV === "production";

  app.get("/auth/login", (req, res) => {
    if (!process.env.CLIENT_ID || !process.env.CLIENT_SECRET) return res.status(503).send("Dashboard OAuth is not configured.");
    const state = crypto.randomBytes(24).toString("hex");
    saveEntry(oauthStates, state, Date.now() + STATE_TTL_MS);
    res.cookie("chrxmee_oauth_state", state, {
      httpOnly: true, sameSite: "lax", secure: secureCookie, maxAge: STATE_TTL_MS, path: "/",
    });
    const params = new URLSearchParams({
      client_id: process.env.CLIENT_ID,
      redirect_uri: redirectUri(),
      response_type: "code",
      scope: "identify guilds",
      state,
    });
    return res.redirect(`https://discord.com/oauth2/authorize?${params}`);
  });

  app.get("/auth/callback", async (req, res) => {
    const state = String(req.query.state || "");
    const expectedState = cookieValue(req, "chrxmee_oauth_state");
    const expiresAt = oauthStates.get(state);
    oauthStates.delete(state);
    res.clearCookie("chrxmee_oauth_state", { httpOnly: true, sameSite: "lax", secure: secureCookie, path: "/" });
    if (!state || state !== expectedState || !expiresAt || expiresAt <= Date.now()) {
      return res.status(400).send("Invalid or expired OAuth state.");
    }
    if (typeof req.query.code !== "string") return res.status(400).send("Discord did not return an authorization code.");
    try {
      const tokenResponse = await fetch("https://discord.com/api/v10/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: process.env.CLIENT_ID,
          client_secret: process.env.CLIENT_SECRET,
          grant_type: "authorization_code",
          code: req.query.code,
          redirect_uri: redirectUri(),
        }),
      });
      if (!tokenResponse.ok) throw new Error(`OAuth token exchange failed (${tokenResponse.status})`);
      const token = await tokenResponse.json();
      const userResponse = await fetch("https://discord.com/api/v10/users/@me", {
        headers: { Authorization: `Bearer ${token.access_token}` },
      });
      const guildResponse = await fetch("https://discord.com/api/v10/users/@me/guilds", {
        headers: { Authorization: `Bearer ${token.access_token}` },
      });
      if (!userResponse.ok || !guildResponse.ok) throw new Error("Discord profile request failed.");
      const user = await userResponse.json();
      const guilds = await guildResponse.json();
      const manageableGuilds = guilds.filter((guild) => (BigInt(guild.permissions) & 0x20n) === 0x20n);
      const sessionId = crypto.randomBytes(32).toString("hex");
      saveEntry(sessions, sessionId, {
        userId: user.id,
        username: user.global_name || user.username,
        guilds: manageableGuilds.map(({ id, name, icon }) => ({ id, name, icon })),
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      res.cookie("chrxmee_session", sessionId, {
        httpOnly: true, sameSite: "lax", secure: secureCookie, maxAge: SESSION_TTL_MS, path: "/",
      });
      return res.redirect("/dashboard");
    } catch (error) {
      console.error("[dashboard] OAuth callback failed:", error.message);
      return res.status(502).send("Discord sign-in failed. Please try again.");
    }
  });

  app.get("/auth/logout", (req, res) => {
    const id = cookieValue(req, "chrxmee_session");
    if (id) sessions.delete(id);
    res.clearCookie("chrxmee_session", { httpOnly: true, sameSite: "lax", secure: secureCookie, path: "/" });
    res.redirect("/");
  });

  app.get("/dashboard", (req, res) => {
    const session = sessionFrom(req, res);
    if (!session) return res.send(page("Dashboard", '<h1 class="mb-4 text-3xl font-bold">Server dashboard</h1><p class="mb-6 text-slate-300">Sign in with Discord to manage and view servers where you have Manage Server.</p><a class="rounded bg-indigo-600 px-4 py-2" href="/auth/login">Continue with Discord</a>'));
    const cards = session.guilds.map((guild) =>
      `<a class="rounded-xl border border-slate-700 bg-slate-900 p-5 hover:border-indigo-400" href="/dashboard/${encodeURIComponent(guild.id)}/staff"><h2 class="font-semibold">${escapeHtml(guild.name)}</h2><p class="mt-2 text-sm text-slate-400">Open server dashboard</p></a>`
    ).join("");
    return res.send(page("Your servers", `<h1 class="mb-2 text-3xl font-bold">Your servers</h1><p class="mb-6 text-slate-400">Signed in as ${escapeHtml(session.username)}. Servers require Manage Server permission.</p><section class="grid gap-4 sm:grid-cols-2">${cards || '<p class="text-slate-400">No manageable servers found.</p>'}</section>`));
  });

  app.get("/dashboard/:guildId/:section", dashboardRequestLimiter, async (req, res) => {
    const session = sessionFrom(req, res);
    if (!session) return res.redirect("/auth/login");
    const { guildId, section } = req.params;
    const guild = session.guilds.find((item) => item.id === guildId);
    if (!guild || !client.guilds.cache.has(guildId)) return res.status(403).send("This server is not available to your account or the bot.");
    const links = ["staff", "protection", "logs", "casino"]
      .map((item) => `<a class="rounded bg-slate-800 px-3 py-2 ${section === item ? "text-indigo-300" : ""}" href="/dashboard/${encodeURIComponent(guildId)}/${item}">${item}</a>`).join("");
    let rows = "";
    let heading = section;
    try {
      if (section === "staff") {
        const [settings, leaderboard, leaves, checks, infractions, promotions] = await Promise.all([
          pool.query("SELECT staff_role_id, points_per_msg, points_per_mod, staff_cooldown_sec FROM guild_settings WHERE guild_id = $1", [guildId]),
          pool.query("SELECT user_id, points FROM staff_points WHERE guild_id = $1 ORDER BY points DESC LIMIT 20", [guildId]),
          pool.query("SELECT user_id, type, reason, start_date, end_date, status FROM loa_requests WHERE guild_id = $1 AND status IN ('PENDING', 'APPROVED') AND end_date > NOW() ORDER BY created_at DESC LIMIT 20", [guildId]),
          pool.query(`SELECT c.id, c.channel_id, c.end_time, COUNT(r.id)::integer AS responses
            FROM activity_checks c LEFT JOIN activity_check_responses r ON r.activity_check_id = c.id
            WHERE c.guild_id = $1 AND c.status = 'ACTIVE' AND c.end_time > NOW()
            GROUP BY c.id ORDER BY c.created_at DESC LIMIT 10`, [guildId]),
          pool.query("SELECT user_id, issuer_id, infraction_type, reason, created_at FROM staff_infractions WHERE guild_id = $1 ORDER BY created_at DESC LIMIT 10", [guildId]),
          pool.query("SELECT user_id, issuer_id, role_id, reason, created_at FROM staff_promotions WHERE guild_id = $1 ORDER BY created_at DESC LIMIT 10", [guildId]),
        ]);
        const config = settings.rows[0] || {};
        rows = `<p>Staff role: ${config.staff_role_id ? `<@&${escapeHtml(config.staff_role_id)}>` : "Not configured"} · Message points: ${Number(config.points_per_msg ?? 1)} · Moderation points: ${Number(config.points_per_mod ?? 5)} · Cooldown: ${Number(config.staff_cooldown_sec ?? 60)}s</p><h2 class="mt-5 font-semibold">Staff points</h2><div class="mt-2 space-y-2">${leaderboard.rows.map((row) => `<p class="rounded bg-slate-900 p-3"><span class="font-semibold">${escapeHtml(row.points)} points</span> · ${escapeHtml(row.user_id)}</p>`).join("") || "<p>No points awarded yet.</p>"}</div><h2 class="mt-5 font-semibold">Active LOA requests</h2><div class="mt-2 space-y-2">${leaves.rows.map((row) => `<p class="rounded bg-slate-900 p-3"><strong>${escapeHtml(row.status)} ${escapeHtml(row.type)}</strong> · ${escapeHtml(row.user_id)} · ends ${escapeHtml(new Date(row.end_date).toLocaleString())}<br>${escapeHtml(row.reason)}</p>`).join("") || "<p>No active or pending LOA requests.</p>"}<h2 class="mt-5 font-semibold">Activity checks</h2><div class="mt-2 space-y-2">${checks.rows.map((row) => `<p class="rounded bg-slate-900 p-3">#${escapeHtml(row.id)} in ${escapeHtml(row.channel_id)} · ${Number(row.responses)} responses · ends ${escapeHtml(new Date(row.end_time).toLocaleString())}</p>`).join("") || "<p>No active activity checks.</p>"}<h2 class="mt-5 font-semibold">Recent infractions</h2><div class="mt-2 space-y-2">${infractions.rows.map((row) => `<p class="rounded bg-slate-900 p-3">${escapeHtml(row.infraction_type)} · ${escapeHtml(row.user_id)} · Issued by ${escapeHtml(row.issuer_id)} · ${escapeHtml(row.reason)}</p>`).join("") || "<p>No infractions recorded.</p>"}<h2 class="mt-5 font-semibold">Recent promotions</h2><div class="mt-2 space-y-2">${promotions.rows.map((row) => `<p class="rounded bg-slate-900 p-3">${escapeHtml(row.user_id)} received role ${escapeHtml(row.role_id)} · Issued by ${escapeHtml(row.issuer_id)} · ${escapeHtml(row.reason)}</p>`).join("") || "<p>No promotions recorded.</p>"}</div>`;
      } else if (section === "protection") {
        const [settings, history, actions] = await Promise.all([
          pool.query("SELECT ping_protection_enabled, ping_protected_users, ping_protected_roles, ping_ignored_users, ping_ignored_roles, ping_ignored_channels, ping_max_mentions, ping_moderation_rules, ping_moderation_window_hours, ping_history_retention_days, ping_retain_leaver_history, log_channel_id FROM guild_settings WHERE guild_id = $1", [guildId]),
          pool.query("SELECT actor_id, target_id, channel_id, created_at FROM ping_history WHERE guild_id = $1 ORDER BY created_at DESC LIMIT 20", [guildId]),
          pool.query("SELECT actor_id, target_id, details, created_at FROM audit_logs WHERE guild_id = $1 AND event_type = 'ping_moderation_action' ORDER BY created_at DESC, id DESC LIMIT 20", [guildId]),
        ]);
        const config = settings.rows[0] || {};
        const rules = Array.isArray(config.ping_moderation_rules) ? config.ping_moderation_rules : [];
        rows = `<p>Ping protection: <strong>${config.ping_protection_enabled ? "Enabled" : "Disabled"}</strong> · Mention timeout threshold: ${Number(config.ping_max_mentions ?? 5)} · Protected users: ${(config.ping_protected_users || []).length} · Protected roles: ${(config.ping_protected_roles || []).length} · Ignored users/roles/channels: ${(config.ping_ignored_users || []).length}/${(config.ping_ignored_roles || []).length}/${(config.ping_ignored_channels || []).length} · Log channel: ${escapeHtml(config.log_channel_id || "Not configured")}</p><p class="mt-3">Escalation window: ${Number(config.ping_moderation_window_hours ?? 168)} hours · History retention: ${Number(config.ping_history_retention_days ?? 84)} days · Retain leaver history: ${config.ping_retain_leaver_history ? "Yes" : "No"}</p><p class="mt-3">Escalation rules: ${escapeHtml(JSON.stringify(rules)) || "[]"}</p><h2 class="mt-5 font-semibold">Recent protected pings</h2><div class="mt-2 space-y-2">${history.rows.map((item) => `<p class="rounded bg-slate-900 p-3">${escapeHtml(item.actor_id)} pinged ${escapeHtml(item.target_id)} · ${escapeHtml(new Date(item.created_at).toLocaleString())}</p>`).join("") || "<p>No recent ping violations.</p>"}</div><h2 class="mt-5 font-semibold">Recent moderation actions</h2><div class="mt-2 space-y-2">${actions.rows.map((item) => `<p class="rounded bg-slate-900 p-3">${escapeHtml(item.details)} · Actor ${escapeHtml(item.actor_id || "unknown")} · Target ${escapeHtml(item.target_id || "—")} · ${escapeHtml(new Date(item.created_at).toLocaleString())}</p>`).join("") || "<p>No ping-moderation actions.</p>"}</div>`;
      } else if (section === "logs") {
        const result = await pool.query("SELECT event_type, actor_id, target_id, channel_id, details, created_at FROM audit_logs WHERE guild_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200", [guildId]);
        rows = `<div class="space-y-3">${result.rows.map((entry) => `<article class="rounded bg-slate-900 p-4"><h2 class="font-semibold">${escapeHtml(entry.event_type)} · ${escapeHtml(new Date(entry.created_at).toLocaleString())}</h2><p class="mt-1 whitespace-pre-wrap text-slate-300">${escapeHtml(entry.details)}</p><p class="mt-2 text-xs text-slate-500">Actor ${escapeHtml(entry.actor_id || "unknown")} · Target ${escapeHtml(entry.target_id || "—")} · Channel ${escapeHtml(entry.channel_id || "—")}</p></article>`).join("") || "<p>No audit events recorded.</p>"}</div>`;
      } else if (section === "casino") {
        rows = `<p>Coinflip, slots, and blackjack use the bot's existing PostgreSQL economy wallet. Wallet balances are user-wide, not scoped to a single server; casino balances are not exposed here.</p><p class="mt-4 text-slate-400">Commands: <code>/coinflip</code>, <code>/slots</code>, and <code>/blackjack</code>.</p>`;
      } else {
        return res.status(404).send("Unknown dashboard section.");
      }
      return res.send(page(`${guild.name} · ${heading}`, `<h1 class="mb-2 text-3xl font-bold">${escapeHtml(guild.name)}</h1><nav class="mb-6 flex flex-wrap gap-2">${links}</nav><section class="rounded-xl border border-slate-800 bg-slate-950/60 p-5">${rows}</section>`));
    } catch (error) {
      console.error("[dashboard] page query failed:", error.message);
      return res.status(500).send("Dashboard data could not be loaded.");
    }
  });
}

module.exports = { mountDashboard };
