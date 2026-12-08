// cogs/ai/settings.js
// Persistent AI settings for users and servers.
//
// The important default: vision is OFF. Chromed only looks at / replies to
// images when a user turns it on, or a server admin turns it on for the guild.

const CACHE_TTL_MS = 30_000;

const USER_DEFAULTS = Object.freeze({
  model: "auto",
  mode: "auto",
  vision: false,
  custom_prompt: "",
});

const SERVER_DEFAULTS = Object.freeze({
  default_model: "auto",
  default_mode: "auto",
  vision: false,
});

const userCache = new Map();
const serverCache = new Map();
const ensuredPools = new WeakSet();

function cacheGet(map, key) {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    map.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(map, key, value) {
  if (map.size > 5000) {
    const cutoff = Date.now() - CACHE_TTL_MS;
    for (const [k, v] of map) if (v.at < cutoff) map.delete(k);
  }
  map.set(key, { value, at: Date.now() });
}

async function ensureTables(pool) {
  if (!pool || ensuredPools.has(pool)) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ai_user_settings (
      user_id TEXT PRIMARY KEY,
      model TEXT DEFAULT 'auto',
      mode TEXT DEFAULT 'auto',
      vision BOOLEAN DEFAULT FALSE,
      custom_prompt TEXT DEFAULT '',
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS ai_server_settings (
      guild_id TEXT PRIMARY KEY,
      default_model TEXT DEFAULT 'auto',
      default_mode TEXT DEFAULT 'auto',
      vision BOOLEAN DEFAULT FALSE,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  ensuredPools.add(pool);
}

async function getUser(pool, userId) {
  const key = String(userId);
  const cached = cacheGet(userCache, key);
  if (cached) return cached;

  try {
    const res = await pool.query(
      `SELECT model, mode, vision, custom_prompt FROM ai_user_settings WHERE user_id = $1`,
      [key]
    );
    const row = res.rows[0];
    const value = {
      ...USER_DEFAULTS,
      ...(row
        ? {
            model: row.model || USER_DEFAULTS.model,
            mode: row.mode || USER_DEFAULTS.mode,
            vision: !!row.vision,
            custom_prompt: row.custom_prompt || "",
          }
        : {}),
    };
    cacheSet(userCache, key, value);
    return value;
  } catch {
    return { ...USER_DEFAULTS };
  }
}

async function setUser(pool, userId, patch = {}) {
  await ensureTables(pool);
  const key = String(userId);
  const current = await getUser(pool, userId);

  const next = {
    model: patch.model ?? current.model,
    mode: patch.mode ?? current.mode,
    vision: patch.vision ?? current.vision,
    custom_prompt: patch.custom_prompt ?? current.custom_prompt,
  };

  await pool.query(
    `INSERT INTO ai_user_settings (user_id, model, mode, vision, custom_prompt, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       model = $2, mode = $3, vision = $4, custom_prompt = $5, updated_at = NOW()`,
    [key, next.model, next.mode, !!next.vision, next.custom_prompt]
  );

  cacheSet(userCache, key, next);
  return next;
}

async function getServer(pool, guildId) {
  if (!guildId) return { ...SERVER_DEFAULTS };
  const key = String(guildId);
  const cached = cacheGet(serverCache, key);
  if (cached) return cached;

  try {
    const res = await pool.query(
      `SELECT default_model, default_mode, vision FROM ai_server_settings WHERE guild_id = $1`,
      [key]
    );
    const row = res.rows[0];
    const value = {
      ...SERVER_DEFAULTS,
      ...(row
        ? {
            default_model: row.default_model || SERVER_DEFAULTS.default_model,
            default_mode: row.default_mode || SERVER_DEFAULTS.default_mode,
            vision: !!row.vision,
          }
        : {}),
    };
    cacheSet(serverCache, key, value);
    return value;
  } catch {
    return { ...SERVER_DEFAULTS };
  }
}

async function setServer(pool, guildId, patch = {}) {
  await ensureTables(pool);
  const key = String(guildId);
  const current = await getServer(pool, guildId);

  const next = {
    default_model: patch.default_model ?? current.default_model,
    default_mode: patch.default_mode ?? current.default_mode,
    vision: patch.vision ?? current.vision,
  };

  await pool.query(
    `INSERT INTO ai_server_settings (guild_id, default_model, default_mode, vision, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (guild_id) DO UPDATE SET
       default_model = $2, default_mode = $3, vision = $4, updated_at = NOW()`,
    [key, next.default_model, next.default_mode, !!next.vision]
  );

  cacheSet(serverCache, key, next);
  return next;
}

/**
 * Effective vision switch. Off unless the user opted in or the server enabled it.
 */
async function visionEnabled(pool, userId, guildId) {
  try {
    const [user, server] = await Promise.all([
      getUser(pool, userId),
      guildId ? getServer(pool, guildId) : Promise.resolve(SERVER_DEFAULTS),
    ]);
    return Boolean(user.vision || server.vision);
  } catch {
    return false;
  }
}

/**
 * Resolve the model / mode / custom prompt for a user.
 * `model` and `mode` are null when nothing explicit is configured.
 */
async function resolve(pool, userId, guildId) {
  const [user, server] = await Promise.all([
    getUser(pool, userId),
    guildId ? getServer(pool, guildId) : Promise.resolve(SERVER_DEFAULTS),
  ]);

  return {
    user,
    server,
    model:
      user.model && user.model !== "auto"
        ? user.model
        : server.default_model && server.default_model !== "auto"
          ? server.default_model
          : null,
    mode:
      user.mode && user.mode !== "auto"
        ? user.mode
        : server.default_mode && server.default_mode !== "auto"
          ? server.default_mode
          : null,
    customPrompt: user.custom_prompt || "",
    vision: Boolean(user.vision || server.vision),
  };
}

module.exports = {
  USER_DEFAULTS,
  SERVER_DEFAULTS,
  ensureTables,
  getUser,
  setUser,
  getServer,
  setServer,
  visionEnabled,
  resolve,
  cache: { userCache, serverCache },
};
