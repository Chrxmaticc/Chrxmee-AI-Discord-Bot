// utils/aliases.js
// Per-server prefix aliases. Alias names and target commands can have spaces:
// `!alias add snipe clear cs` makes `!cs` run `!snipe clear`.
// `!alias add snipe clear "clear snipes"` makes `!clear snipes` run it too.

const ensured = new WeakSet();
const MAX_ALIAS_LENGTH = 40;

async function ensureTables(pool) {
  if (!pool || ensured.has(pool)) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS command_aliases (
      guild_id BIGINT NOT NULL,
      alias TEXT NOT NULL,
      command_name TEXT NOT NULL,
      created_by BIGINT,
      created_at TIMESTAMP DEFAULT NOW(),
      PRIMARY KEY (guild_id, alias)
    )
  `);
  ensured.add(pool);
}

function normalizeAlias(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^[!/.,;:]+/, "")
    .replace(/\s+/g, " ")
    .slice(0, MAX_ALIAS_LENGTH)
    .trim();
}

function isValidAlias(alias) {
  return typeof alias === "string"
    && alias.length >= 1
    && alias.length <= MAX_ALIAS_LENGTH
    && /^[a-z0-9_-]+(?: [a-z0-9_-]+)*$/.test(alias);
}

function normalizeTarget(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^[!/.,;:]+/, "")
    .replace(/\s+/g, " ")
    .slice(0, 80)
    .trim();
}

// Resolve a target chain like `snipe clear`, `ai user show` or `ping` against
// the real command definitions. Returns { commandName, group, sub, chain } or null.
function parseAliasTarget(rawTarget, lookup) {
  const chain = normalizeTarget(rawTarget);
  if (!chain) return null;
  const parts = chain.split(" ");
  const commandName = parts[0];
  let command = null;
  try {
    command = typeof lookup === "function" ? lookup(commandName) : null;
  } catch {
    command = null;
  }
  if (!command) return null;

  let meta = { options: [] };
  try { meta = command.data.toJSON(); } catch {}
  const top = meta.options || [];
  const groups = top.filter((o) => o.type === 2);
  const subs = top.filter((o) => o.type === 1);
  let group = null;
  let sub = null;

  if (groups.length) {
    if (parts.length < 3) return null;
    const grp = groups.find((o) => o.name === parts[1]);
    if (!grp) return null;
    group = grp.name;
    const sb = (grp.options || []).find((o) => o.type === 1 && o.name === parts[2]);
    if (!sb) return null;
    sub = sb.name;
    if (parts.length > 3) return null;
  } else if (subs.length) {
    if (parts.length === 1) {
      const defName = command.defaultSubcommand || command.prefix?.defaultSubcommand || null;
      const def = defName ? subs.find((o) => o.name === String(defName).toLowerCase()) : null;
      if (!def) return null;
      sub = def.name;
    } else {
      const sb = subs.find((o) => o.name === parts[1]);
      if (!sb) return null;
      sub = sb.name;
      if (parts.length > 2) return null;
    }
  } else if (parts.length > 1) {
    return null;
  }

  return {
    commandName,
    group,
    sub,
    chain: [commandName, group, sub].filter(Boolean).join(" "),
  };
}

async function getAlias(pool, guildId, alias) {
  if (!pool || !guildId) return null;
  await ensureTables(pool);
  const res = await pool.query(
    `SELECT command_name FROM command_aliases WHERE guild_id = $1 AND alias = $2`,
    [String(guildId), String(alias).toLowerCase()]
  );
  return res.rows[0]?.command_name || null;
}

async function getAliasRow(pool, guildId, alias) {
  if (!pool || !guildId) return null;
  await ensureTables(pool);
  const res = await pool.query(
    `SELECT * FROM command_aliases WHERE guild_id = $1 AND alias = $2`,
    [String(guildId), String(alias).toLowerCase()]
  );
  return res.rows[0] || null;
}

async function listAliases(pool, guildId, commandName = null) {
  if (!pool || !guildId) return [];
  await ensureTables(pool);
  const params = [String(guildId)];
  let sql = `SELECT alias, command_name, created_by, created_at FROM command_aliases WHERE guild_id = $1`;
  if (commandName) {
    params.push(String(commandName).toLowerCase());
    sql += ` AND command_name = $2`;
  }
  sql += ` ORDER BY alias ASC`;
  const res = await pool.query(sql, params);
  return res.rows;
}

async function countAliases(pool, guildId) {
  if (!pool || !guildId) return 0;
  await ensureTables(pool);
  const res = await pool.query(
    `SELECT COUNT(*)::int AS c FROM command_aliases WHERE guild_id = $1`,
    [String(guildId)]
  );
  return res.rows[0]?.c || 0;
}

async function setAlias(pool, guildId, alias, commandName, createdBy = null) {
  await ensureTables(pool);
  await pool.query(
    `INSERT INTO command_aliases (guild_id, alias, command_name, created_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (guild_id, alias) DO UPDATE SET command_name = EXCLUDED.command_name, created_by = EXCLUDED.created_by`,
    [String(guildId), String(alias).toLowerCase(), String(commandName).toLowerCase(), createdBy ? String(createdBy) : null]
  );
}

async function removeAlias(pool, guildId, alias) {
  await ensureTables(pool);
  const res = await pool.query(
    `DELETE FROM command_aliases WHERE guild_id = $1 AND alias = $2 RETURNING alias, command_name`,
    [String(guildId), String(alias).toLowerCase()]
  );
  return res.rows[0] || null;
}

module.exports = {
  MAX_ALIAS_LENGTH,
  ensureTables,
  normalizeAlias,
  isValidAlias,
  normalizeTarget,
  parseAliasTarget,
  getAlias,
  getAliasRow,
  listAliases,
  countAliases,
  setAlias,
  removeAlias,
};
