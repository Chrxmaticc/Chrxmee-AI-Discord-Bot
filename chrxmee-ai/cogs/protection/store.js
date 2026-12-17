let pool = null;
const settingsCache = new Map();
const SETTINGS_TTL_MS = 30_000;
const MAX_SETTINGS_CACHE = 500;

function setPool(value) {
  pool = value;
}

function requirePool() {
  if (!pool) throw new Error("protection store: PostgreSQL pool is not attached");
}

async function ensureTables() {
  requirePool();
  await pool.query(`
    ALTER TABLE guild_settings
      ADD COLUMN IF NOT EXISTS staff_role_id BIGINT,
      ADD COLUMN IF NOT EXISTS points_per_msg INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS points_per_mod INTEGER NOT NULL DEFAULT 5,
      ADD COLUMN IF NOT EXISTS staff_cooldown_sec INTEGER NOT NULL DEFAULT 60,
      ADD COLUMN IF NOT EXISTS log_channel_id BIGINT,
      ADD COLUMN IF NOT EXISTS ping_protection_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS ping_protected_users JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS ping_protected_roles JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS ping_ignored_users JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS ping_ignored_roles JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS ping_ignored_channels JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS ping_max_mentions INTEGER NOT NULL DEFAULT 5,
      ADD COLUMN IF NOT EXISTS ping_moderation_rules JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS ping_moderation_window_hours INTEGER NOT NULL DEFAULT 168,
      ADD COLUMN IF NOT EXISTS ping_history_retention_days INTEGER NOT NULL DEFAULT 84,
      ADD COLUMN IF NOT EXISTS ping_retain_leaver_history BOOLEAN NOT NULL DEFAULT FALSE
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS staff_points (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      points BIGINT NOT NULL DEFAULT 0 CHECK (points >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS staff_profiles (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      activity_status TEXT NOT NULL DEFAULT 'ACTIVE',
      on_duty BOOLEAN NOT NULL DEFAULT FALSE,
      on_break BOOLEAN NOT NULL DEFAULT FALSE,
      break_started_at TIMESTAMPTZ,
      last_clock_in TIMESTAMPTZ,
      custom_intro TEXT,
      custom_nickname TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
    ALTER TABLE staff_profiles
      ADD COLUMN IF NOT EXISTS on_break BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS break_started_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS custom_nickname TEXT;
    CREATE TABLE IF NOT EXISTS staff_shifts (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      clock_in TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      clock_out TIMESTAMPTZ,
      duration_seconds BIGINT
    );
    CREATE INDEX IF NOT EXISTS staff_shifts_user_idx
      ON staff_shifts (guild_id, user_id, clock_in DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS staff_shifts_one_open_idx
      ON staff_shifts (guild_id, user_id) WHERE clock_out IS NULL;
    CREATE TABLE IF NOT EXISTS staff_infractions (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      issuer_id BIGINT NOT NULL,
      infraction_type TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS staff_promotions (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      issuer_id BIGINT NOT NULL,
      role_id BIGINT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS staff_reviews (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      staff_user_id BIGINT NOT NULL,
      reviewer_id BIGINT NOT NULL,
      stars SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
      comment TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS activity_checks (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      message_id BIGINT,
      channel_id BIGINT NOT NULL,
      end_time TIMESTAMPTZ NOT NULL,
      target_roles JSONB NOT NULL DEFAULT '[]'::jsonb,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      initiator_id BIGINT,
      is_automated BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS activity_checks_guild_status_idx
      ON activity_checks (guild_id, status, end_time DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS activity_checks_one_active_guild_idx
      ON activity_checks (guild_id) WHERE status = 'ACTIVE';
    CREATE TABLE IF NOT EXISTS activity_check_responses (
      id BIGSERIAL PRIMARY KEY,
      activity_check_id BIGINT NOT NULL REFERENCES activity_checks(id) ON DELETE CASCADE,
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (activity_check_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS activity_check_responses_guild_user_idx
      ON activity_check_responses (guild_id, user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS loa_requests (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      type TEXT NOT NULL DEFAULT 'LOA' CHECK (type IN ('LOA', 'RA')),
      reason TEXT NOT NULL,
      start_date TIMESTAMPTZ NOT NULL,
      end_date TIMESTAMPTZ NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'APPROVED', 'DENIED', 'ENDED')),
      approver_id BIGINT,
      rejection_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (end_date > start_date)
    );
    CREATE INDEX IF NOT EXISTS loa_requests_guild_status_idx
      ON loa_requests (guild_id, status, end_date DESC);
    CREATE INDEX IF NOT EXISTS loa_requests_user_status_idx
      ON loa_requests (guild_id, user_id, status, end_date DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS loa_requests_one_active_user_idx
      ON loa_requests (guild_id, user_id, type)
      WHERE status IN ('PENDING', 'APPROVED');
    CREATE INDEX IF NOT EXISTS staff_infractions_user_idx
      ON staff_infractions (guild_id, user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS staff_promotions_user_idx
      ON staff_promotions (guild_id, user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS staff_reviews_user_idx
      ON staff_reviews (guild_id, staff_user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS audit_logs (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      event_type TEXT NOT NULL,
      actor_id BIGINT,
      target_id BIGINT,
      channel_id BIGINT,
      details TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS audit_logs_guild_created_idx
      ON audit_logs (guild_id, created_at DESC, id DESC);
    CREATE TABLE IF NOT EXISTS ping_history (
      id BIGSERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      actor_id BIGINT NOT NULL,
      target_id BIGINT NOT NULL,
      message_id BIGINT,
      channel_id BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS ping_protection_toggles (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      disabled_until TIMESTAMPTZ,
      PRIMARY KEY (guild_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS ping_protection_leavers (
      guild_id BIGINT NOT NULL,
      user_id BIGINT NOT NULL,
      left_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS ping_history_guild_created_idx
      ON ping_history (guild_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS ping_history_actor_created_idx
      ON ping_history (guild_id, actor_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS ping_history_target_created_idx
      ON ping_history (guild_id, target_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS ping_audit_actor_created_idx
      ON audit_logs (guild_id, actor_id, created_at DESC)
      WHERE event_type = 'ping_moderation_action';
  `);
}

async function getGuildSettings(guildId) {
  requirePool();
  const cached = settingsCache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const result = await pool.query(
    "SELECT * FROM guild_settings WHERE guild_id = $1",
    [guildId]
  );
  const value = result.rows[0] || null;
  if (settingsCache.size >= MAX_SETTINGS_CACHE && !settingsCache.has(guildId)) {
    settingsCache.delete(settingsCache.keys().next().value);
  }
  settingsCache.set(guildId, { value, expiresAt: Date.now() + SETTINGS_TTL_MS });
  return value;
}

function invalidateGuildSettings(guildId) {
  settingsCache.delete(guildId);
}

async function addStaffPoints(guildId, userId, points) {
  requirePool();
  if (!Number.isSafeInteger(points) || points <= 0) return;
  await pool.query(
    `INSERT INTO staff_points (guild_id, user_id, points)
     VALUES ($1, $2, $3)
     ON CONFLICT (guild_id, user_id)
     DO UPDATE SET points = staff_points.points + EXCLUDED.points, updated_at = NOW()`,
    [guildId, userId, points]
  );
}

async function isProtectionPaused(guildId, userId) {
  requirePool();
  const result = await pool.query(
    "SELECT 1 FROM ping_protection_toggles WHERE guild_id = $1 AND user_id = $2 AND disabled_until > NOW()",
    [guildId, userId]
  );
  return result.rowCount > 0;
}

async function recordPing(guildId, actorId, targetId, messageId, channelId) {
  requirePool();
  const settings = await getGuildSettings(guildId);
  const retentionDays = Math.max(1, Math.min(Number(settings?.ping_history_retention_days) || 84, 365));
  await pool.query(
    `INSERT INTO ping_history (guild_id, actor_id, target_id, message_id, channel_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [guildId, actorId, targetId, messageId || null, channelId || null]
  );
  await pool.query(
    `DELETE FROM ping_history
     WHERE guild_id = $1
       AND (
         created_at < NOW() - ($2::integer * INTERVAL '1 day')
         OR id NOT IN (
           SELECT id FROM ping_history
           WHERE guild_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT 2000
         )
       )`,
    [guildId, retentionDays]
  );
}

async function removeMemberHistory(guildId, userId) {
  requirePool();
  await pool.query(
    "DELETE FROM ping_history WHERE guild_id = $1 AND (actor_id = $2 OR target_id = $2)",
    [guildId, userId]
  );
  await pool.query(
    "DELETE FROM audit_logs WHERE guild_id = $1 AND event_type = 'ping_moderation_action' AND (actor_id = $2 OR target_id = $2)",
    [guildId, userId]
  );
  await pool.query(
    "DELETE FROM ping_protection_leavers WHERE guild_id = $1 AND user_id = $2",
    [guildId, userId]
  );
}

async function markMemberLeft(guildId, userId) {
  requirePool();
  const settings = await getGuildSettings(guildId);
  const retentionDays = Math.max(1, Math.min(Number(settings?.ping_history_retention_days) || 84, 365));
  await pool.query(
    "DELETE FROM ping_history WHERE guild_id = $1 AND created_at < NOW() - ($2::integer * INTERVAL '1 day')",
    [guildId, retentionDays]
  );
  await pool.query(
    `DELETE FROM audit_logs
     WHERE guild_id = $1 AND event_type = 'ping_moderation_action'
       AND created_at < NOW() - ($2::integer * INTERVAL '1 day')`,
    [guildId, retentionDays]
  );
  await pool.query(
    "DELETE FROM ping_protection_leavers WHERE guild_id = $1 AND left_at < NOW() - ($2::integer * INTERVAL '1 day')",
    [guildId, retentionDays]
  );
  if (!settings?.ping_retain_leaver_history) {
    return removeMemberHistory(guildId, userId);
  }
  await pool.query(
    `INSERT INTO ping_protection_leavers (guild_id, user_id, left_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (guild_id, user_id) DO UPDATE SET left_at = NOW()`,
    [guildId, userId]
  );
}

async function markMemberJoined(guildId, userId) {
  requirePool();
  await pool.query(
    "DELETE FROM ping_protection_leavers WHERE guild_id = $1 AND user_id = $2",
    [guildId, userId]
  );
}

async function logProtection(client, guild, eventType, details = {}) {
  requirePool();
  const text = String(details.details || "").slice(0, 1000);
  await pool.query(
    `INSERT INTO audit_logs (guild_id, event_type, actor_id, target_id, channel_id, details)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [guild.id, eventType, details.actorId || null, details.targetId || null,
      details.channelId || null, text]
  );
  await pool.query(
    `DELETE FROM audit_logs
     WHERE guild_id = $1
       AND id NOT IN (
         SELECT id FROM audit_logs
         WHERE guild_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT 200
       )`,
    [guild.id]
  );

  const settings = await getGuildSettings(guild.id);
  if (!settings?.log_channel_id) return;
  const channel = guild.channels.cache.get(String(settings.log_channel_id));
  if (!channel?.isTextBased()) return;
  const { EmbedBuilder } = require("discord.js");
  await channel.send({
    embeds: [new EmbedBuilder()
      .setColor(0x7c7ce0)
      .setTitle(`Protection log · ${eventType}`)
      .setDescription(text || "No additional details.")
      .addFields(
        ...(details.actorId ? [{ name: "Actor", value: `<@${details.actorId}>`, inline: true }] : []),
        ...(details.targetId ? [{ name: "Target", value: `<@${details.targetId}>`, inline: true }] : [])
      )
      .setTimestamp()],
    allowedMentions: { parse: [] },
  }).catch((error) => console.error("[protection] failed to send log:", error.message));
}

module.exports = {
  setPool,
  ensureTables,
  getGuildSettings,
  invalidateGuildSettings,
  addStaffPoints,
  isProtectionPaused,
  recordPing,
  removeMemberHistory,
  markMemberLeft,
  markMemberJoined,
  logProtection,
};
