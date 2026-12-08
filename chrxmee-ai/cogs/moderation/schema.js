// cogs/moderation/schema.js
// DDL for the moderation cog. Safe to run on every boot.

async function ensureTables(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS moderation_config (
      guild_id TEXT PRIMARY KEY,
      config JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS mod_cases (
      guild_id TEXT NOT NULL,
      case_id TEXT NOT NULL,
      type TEXT,
      target_id TEXT,
      mod_id TEXT,
      reason TEXT,
      duration BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'active',
      notes JSONB NOT NULL DEFAULT '[]'::jsonb,
      ref_case TEXT,
      PRIMARY KEY (guild_id, case_id)
    );

    CREATE INDEX IF NOT EXISTS mod_cases_guild_created_idx
      ON mod_cases (guild_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS mod_cases_guild_target_idx
      ON mod_cases (guild_id, target_id);

    CREATE TABLE IF NOT EXISTS mod_warns (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      case_id TEXT NOT NULL,
      mod_id TEXT,
      reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ,
      PRIMARY KEY (guild_id, user_id, case_id)
    );

    CREATE TABLE IF NOT EXISTS mod_notes (
      id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      mod_id TEXT,
      note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS mod_notes_guild_user_idx
      ON mod_notes (guild_id, user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS mod_watchlist (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      mod_id TEXT,
      reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
  `);
}

module.exports = { ensureTables };
