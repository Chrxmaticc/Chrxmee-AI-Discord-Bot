// utils/toggles.js
// Per-server command, subcommand and plugin ("module") toggles. A disabled
// command, subcommand or plugin is blocked in slash and prefix use.
// Subcommands are stored as their full path, like `snipe clear`.

const { getModuleIdForCommand } = require("./modules");

const ensured = new WeakSet();

async function ensureTables(pool) {
  if (!pool || ensured.has(pool)) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guild_toggles (
      guild_id BIGINT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      updated_by BIGINT,
      updated_at TIMESTAMP DEFAULT NOW(),
      PRIMARY KEY (guild_id, kind, name)
    )
  `);
  ensured.add(pool);
}

async function setGuildToggle(pool, guildId, kind, name, enabled, userId = null) {
  await ensureTables(pool);
  await pool.query(
    `INSERT INTO guild_toggles (guild_id, kind, name, enabled, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (guild_id, kind, name) DO UPDATE SET enabled = $4, updated_by = $5, updated_at = NOW()`,
    [String(guildId), kind, String(name).toLowerCase(), Boolean(enabled), userId ? String(userId) : null]
  );
}

function normalizePath(value) {
  return String(value || "").trim().toLowerCase().replace(/^[!/]+/, "").replace(/\s+/g, " ");
}

function subcommandPath(commandName, group, sub) {
  return [commandName, group, sub].filter(Boolean).map((part) => String(part).toLowerCase()).join(" ");
}

async function getGuildToggles(pool, guildId) {
  const out = { disabledCommands: new Set(), disabledPlugins: new Set(), disabledSubcommands: new Set() };
  if (!pool || !guildId) return out;
  try {
    await ensureTables(pool);
    const res = await pool.query(
      `SELECT kind, name, enabled FROM guild_toggles WHERE guild_id = $1`,
      [String(guildId)]
    );
    for (const row of res.rows) {
      if (row.enabled) continue;
      const name = String(row.name).toLowerCase();
      if (row.kind === "command") out.disabledCommands.add(name);
      if (row.kind === "plugin") out.disabledPlugins.add(name);
      if (row.kind === "subcommand") out.disabledSubcommands.add(normalizePath(name));
    }
  } catch {}
  return out;
}

async function isCommandDisabled(pool, guildId, commandName, subPath = null) {
  if (!pool || !guildId) return false;
  const name = String(commandName || "").toLowerCase();
  if (!name || name === "toggle") return false;
  try {
    await ensureTables(pool);
    const plugin = getModuleIdForCommand(name);
    const path = subPath ? normalizePath(subPath) : null;
    let sql =
      `SELECT kind, name, enabled FROM guild_toggles
       WHERE guild_id = $1 AND ((kind = 'command' AND name = $2) OR (kind = 'plugin' AND name = $3)`;
    const params = [String(guildId), name, plugin];
    if (path) {
      sql += ` OR (kind = 'subcommand' AND name = $4)`;
      params.push(path);
    }
    sql += `)`;
    const res = await pool.query(sql, params);
    return res.rows.some((row) => !row.enabled);
  } catch {
    return false;
  }
}

async function isPluginDisabled(pool, guildId, pluginId) {
  if (!pool || !guildId) return false;
  const toggles = await getGuildToggles(pool, guildId);
  return toggles.disabledPlugins.has(String(pluginId || "").toLowerCase());
}

async function listGuildToggles(pool, guildId) {
  if (!pool || !guildId) return [];
  try {
    await ensureTables(pool);
    const res = await pool.query(
      `SELECT kind, name, enabled, updated_by, updated_at FROM guild_toggles
       WHERE guild_id = $1 AND enabled = FALSE ORDER BY kind ASC, name ASC`,
      [String(guildId)]
    );
    return res.rows;
  } catch {
    return [];
  }
}

async function clearGuildToggles(pool, guildId, kind = null, name = null) {
  if (!pool || !guildId) return;
  await ensureTables(pool);
  if (kind && name) {
    await pool.query(
      `DELETE FROM guild_toggles WHERE guild_id = $1 AND kind = $2 AND name = $3`,
      [String(guildId), kind, String(name).toLowerCase()]
    );
    return;
  }
  if (kind) {
    await pool.query(`DELETE FROM guild_toggles WHERE guild_id = $1 AND kind = $2`, [String(guildId), kind]);
    return;
  }
  await pool.query(`DELETE FROM guild_toggles WHERE guild_id = $1`, [String(guildId)]);
}

module.exports = {
  ensureTables,
  normalizePath,
  subcommandPath,
  setGuildToggle,
  getGuildToggles,
  isCommandDisabled,
  isPluginDisabled,
  listGuildToggles,
  clearGuildToggles,
};
