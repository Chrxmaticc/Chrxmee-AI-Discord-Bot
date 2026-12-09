/* cogs/video/store.js — postgres storage for /video release feeds */
let pool = null;
const ensured = new WeakSet();

function setPool(p) {
  pool = p;
  console.log("[video] pool attached:", !!pool);
}

function requirePool() {
  if (!pool) throw new Error("video store: pool not attached");
}

async function ensureTables(p = pool) {
  if (!p) return;
  if (ensured.has(p)) return;
  await p.query(`
    CREATE TABLE IF NOT EXISTS video_feeds (
      id SERIAL PRIMARY KEY,
      guild_id TEXT NOT NULL,
      owner_id TEXT,
      platform TEXT NOT NULL DEFAULT 'youtube',
      account TEXT,
      feed_url TEXT NOT NULL,
      resolved_id TEXT,
      source_kind TEXT DEFAULT 'feed',
      match_text TEXT,
      channel_id TEXT,
      message TEXT,
      use_embed BOOLEAN DEFAULT TRUE,
      color TEXT DEFAULT '7c7ce0',
      ping_role TEXT,
      ping_everyone BOOLEAN DEFAULT FALSE,
      ping_owner BOOLEAN DEFAULT FALSE,
      thumbnail BOOLEAN DEFAULT TRUE,
      footer TEXT,
      keyword TEXT,
      ignore_shorts BOOLEAN DEFAULT FALSE,
      dm_owner BOOLEAN DEFAULT FALSE,
      silent BOOLEAN DEFAULT FALSE,
      interval_minutes INTEGER DEFAULT 10,
      enabled BOOLEAN DEFAULT TRUE,
      last_checked TIMESTAMPTZ,
      last_video JSONB,
      last_error TEXT,
      error_count INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS video_feeds_guild_idx ON video_feeds (guild_id);
    CREATE INDEX IF NOT EXISTS video_feeds_due_idx ON video_feeds (last_checked);

    CREATE TABLE IF NOT EXISTS video_seen (
      feed_id INTEGER NOT NULL REFERENCES video_feeds(id) ON DELETE CASCADE,
      video_id TEXT NOT NULL,
      posted_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (feed_id, video_id)
    );

    CREATE TABLE IF NOT EXISTS video_defaults (
      guild_id TEXT PRIMARY KEY,
      channel_id TEXT,
      message TEXT,
      use_embed BOOLEAN DEFAULT TRUE,
      color TEXT DEFAULT '7c7ce0',
      ping_role TEXT,
      thumbnail BOOLEAN DEFAULT TRUE,
      footer TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  ensured.add(p);
}

const GUILD_DEFAULTS = Object.freeze({
  channelId: null,
  message: null,
  useEmbed: true,
  color: "7c7ce0",
  pingRole: null,
  thumbnail: true,
  footer: null,
});

function rowToFeed(row) {
  return {
    id: row.id,
    guildId: row.guild_id,
    ownerId: row.owner_id || null,
    platform: row.platform,
    account: row.account || "",
    feedUrl: row.feed_url,
    resolvedId: row.resolved_id || null,
    sourceKind: row.source_kind || "feed",
    matchText: row.match_text || null,
    channelId: row.channel_id || null,
    message: row.message || null,
    useEmbed: row.use_embed !== false,
    color: row.color || "7c7ce0",
    pingRole: row.ping_role || null,
    pingEveryone: !!row.ping_everyone,
    pingOwner: !!row.ping_owner,
    thumbnail: row.thumbnail !== false,
    footer: row.footer || null,
    keyword: row.keyword || null,
    ignoreShorts: !!row.ignore_shorts,
    dmOwner: !!row.dm_owner,
    silent: !!row.silent,
    intervalMinutes: row.interval_minutes || 10,
    enabled: row.enabled !== false,
    lastChecked: row.last_checked ? new Date(row.last_checked).getTime() : null,
    lastVideo: row.last_video || null,
    lastError: row.last_error || null,
    errorCount: row.error_count || 0,
    createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
  };
}

async function create(data) {
  requirePool();
  await ensureTables();
  const values = {
    guild_id: String(data.guildId),
    owner_id: data.ownerId ? String(data.ownerId) : null,
    platform: data.platform || "custom",
    account: data.account || null,
    feed_url: data.feedUrl,
    resolved_id: data.resolvedId || null,
    source_kind: data.sourceKind || "feed",
    match_text: data.matchText || null,
    channel_id: data.channelId ? String(data.channelId) : null,
    message: data.message ?? null,
    use_embed: data.useEmbed !== false,
    color: data.color || "7c7ce0",
    ping_role: data.pingRole || null,
    ping_everyone: data.pingEveryone === true,
    ping_owner: data.pingOwner === true,
    thumbnail: data.thumbnail !== false,
    footer: data.footer || null,
    keyword: data.keyword || null,
    ignore_shorts: data.ignoreShorts === true,
    dm_owner: data.dmOwner === true,
    silent: data.silent === true,
    interval_minutes: data.intervalMinutes || 10,
    enabled: data.enabled !== false,
  };
  const cols = Object.keys(values);
  const res = await pool.query(
    `INSERT INTO video_feeds (${cols.join(", ")})
     VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})
     RETURNING *`,
    cols.map((c) => values[c])
  );
  return rowToFeed(res.rows[0]);
}

async function get(id, guildId) {
  requirePool();
  await ensureTables();
  const res = await pool.query(
    `SELECT * FROM video_feeds WHERE id = $1 AND guild_id = $2`,
    [id, String(guildId)]
  );
  return res.rows[0] ? rowToFeed(res.rows[0]) : null;
}

async function list(guildId) {
  requirePool();
  await ensureTables();
  const res = await pool.query(
    `SELECT * FROM video_feeds WHERE guild_id = $1 ORDER BY id ASC`,
    [String(guildId)]
  );
  return res.rows.map(rowToFeed);
}

async function update(id, guildId, patch = {}) {
  const current = await get(id, guildId);
  if (!current) return null;
  const next = { ...current, ...patch };
  await pool.query(
    `UPDATE video_feeds SET
       platform = $1, account = $2, feed_url = $3, resolved_id = $4, source_kind = $5,
       match_text = $6, channel_id = $7, message = $8, use_embed = $9, color = $10,
       ping_role = $11, ping_everyone = $12, ping_owner = $13, thumbnail = $14, footer = $15,
       keyword = $16, ignore_shorts = $17, dm_owner = $18, silent = $19, interval_minutes = $20,
       enabled = $21
     WHERE id = $22 AND guild_id = $23`,
    [
      next.platform,
      next.account || null,
      next.feedUrl,
      next.resolvedId || null,
      next.sourceKind || "feed",
      next.matchText || null,
      next.channelId,
      next.message ?? null,
      next.useEmbed !== false,
      next.color || "7c7ce0",
      next.pingRole || null,
      next.pingEveryone === true,
      next.pingOwner === true,
      next.thumbnail !== false,
      next.footer || null,
      next.keyword || null,
      next.ignoreShorts === true,
      next.dmOwner === true,
      next.silent === true,
      Math.max(5, Number(next.intervalMinutes) || 10),
      next.enabled !== false,
      id,
      String(guildId),
    ]
  );
  return get(id, guildId);
}

async function remove(id, guildId) {
  requirePool();
  await ensureTables();
  const res = await pool.query(
    `DELETE FROM video_feeds WHERE id = $1 AND guild_id = $2`,
    [id, String(guildId)]
  );
  return res.rowCount > 0;
}

async function dueFeeds(limit = 25) {
  requirePool();
  await ensureTables();
  const res = await pool.query(
    `SELECT * FROM video_feeds
      WHERE enabled = true
        AND (last_checked IS NULL
             OR last_checked < NOW() - make_interval(mins => GREATEST(interval_minutes, 5)))
      ORDER BY last_checked ASC NULLS FIRST
      LIMIT $1`,
    [limit]
  );
  return res.rows.map(rowToFeed);
}

async function markChecked(id, info = {}) {
  requirePool();
  await ensureTables();
  const error = info.error ? String(info.error).slice(0, 500) : null;
  const res = await pool.query(
    `UPDATE video_feeds SET
       last_checked = NOW(),
       last_video = COALESCE($2::jsonb, last_video),
       last_error = $3::text,
       error_count = CASE WHEN $3::text IS NULL THEN 0 ELSE error_count + 1 END
     WHERE id = $1`,
    [id, info.lastVideo ? JSON.stringify(info.lastVideo) : null, error]
  );
  if (!res.rowCount) throw new Error(`feed #${id} was not found when saving the check`);
}

async function getSeen(feedId, ids) {
  requirePool();
  if (!ids.length) return new Set();
  const res = await pool.query(
    `SELECT video_id FROM video_seen WHERE feed_id = $1 AND video_id = ANY($2::text[])`,
    [feedId, ids]
  );
  return new Set(res.rows.map((r) => r.video_id));
}

async function markSeen(feedId, ids) {
  requirePool();
  if (!ids.length) return;
  await pool.query(
    `INSERT INTO video_seen (feed_id, video_id)
     SELECT $1, unnest($2::text[])
     ON CONFLICT DO NOTHING`,
    [feedId, ids]
  );
}

async function pruneSeen(feedId, keep = 400) {
  requirePool();
  await pool.query(
    `DELETE FROM video_seen
      WHERE feed_id = $1
        AND video_id NOT IN (
          SELECT video_id FROM video_seen
           WHERE feed_id = $1
           ORDER BY posted_at DESC, video_id DESC
           LIMIT $2
        )`,
    [feedId, keep]
  );
}

async function resetFeed(id, guildId) {
  requirePool();
  await pool.query(
    `UPDATE video_feeds
        SET last_checked = NULL, last_video = NULL, last_error = NULL, error_count = 0
      WHERE id = $1 AND guild_id = $2`,
    [id, String(guildId)]
  );
  await pool.query(`DELETE FROM video_seen WHERE feed_id = $1`, [id]);
}

async function countForGuild(guildId) {
  requirePool();
  await ensureTables();
  const res = await pool.query(
    `SELECT COUNT(*)::int AS n FROM video_feeds WHERE guild_id = $1`,
    [String(guildId)]
  );
  return res.rows[0]?.n || 0;
}

async function countForOwner(guildId, ownerId) {
  requirePool();
  const res = await pool.query(
    `SELECT COUNT(*)::int AS n FROM video_feeds WHERE guild_id = $1 AND owner_id = $2`,
    [String(guildId), String(ownerId)]
  );
  return res.rows[0]?.n || 0;
}

async function getDefaults(guildId) {
  requirePool();
  await ensureTables();
  try {
    const res = await pool.query(`SELECT * FROM video_defaults WHERE guild_id = $1`, [String(guildId)]);
    const row = res.rows[0];
    if (!row) return { ...GUILD_DEFAULTS };
    return {
      channelId: row.channel_id || null,
      message: row.message || null,
      useEmbed: row.use_embed !== false,
      color: row.color || "7c7ce0",
      pingRole: row.ping_role || null,
      thumbnail: row.thumbnail !== false,
      footer: row.footer || null,
    };
  } catch {
    return { ...GUILD_DEFAULTS };
  }
}

async function setDefaults(guildId, patch = {}) {
  requirePool();
  await ensureTables();
  const current = await getDefaults(guildId);
  const next = { ...current, ...patch };
  await pool.query(
    `INSERT INTO video_defaults (guild_id, channel_id, message, use_embed, color, ping_role, thumbnail, footer, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (guild_id) DO UPDATE SET
       channel_id = $2, message = $3, use_embed = $4, color = $5,
       ping_role = $6, thumbnail = $7, footer = $8, updated_at = NOW()`,
    [
      String(guildId),
      next.channelId || null,
      next.message ?? null,
      next.useEmbed !== false,
      next.color || "7c7ce0",
      next.pingRole || null,
      next.thumbnail !== false,
      next.footer || null,
    ]
  );
  return getDefaults(guildId);
}

module.exports = {
  setPool,
  ensureTables,
  create,
  get,
  list,
  update,
  remove,
  resetFeed,
  dueFeeds,
  markChecked,
  getSeen,
  markSeen,
  pruneSeen,
  countForGuild,
  countForOwner,
  getDefaults,
  setDefaults,
};
