// utils/aliases.js
// Per-server prefix aliases: `!alias add ask a` makes `!a hello` run `ask`.

const ensured = new WeakSet();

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
  return String(raw || "").trim().toLowerCase().replace(/^[!/.,;:]+/, "").slice(0, 32);
}

function isValidAlias(alias) {
  return /^[a-z0-9_-]{1,32}$/.test(alias);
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
  ensureTables,
  normalizeAlias,
  isValidAlias,
  getAlias,
  getAliasRow,
  listAliases,
  countAliases,
  setAlias,
  removeAlias,
};
