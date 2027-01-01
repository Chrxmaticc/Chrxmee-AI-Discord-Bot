// utils/botProfile.js
// Saves the bot's own profile (avatar, banner, bio, username, status) when the
// owner uses force customize, and applies it again on every restart.

const ensured = new WeakSet();
const STATUS_URL = "https://twitch.tv/chrxmeelst";

async function ensureTable(pool) {
  if (!pool || ensured.has(pool)) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bot_profile (
      id INTEGER PRIMARY KEY,
      avatar_data TEXT,
      avatar_hash TEXT,
      banner_data TEXT,
      banner_hash TEXT,
      bio TEXT,
      username TEXT,
      status TEXT,
      updated_at TIMESTAMP DEFAULT NOW()
    );
    ALTER TABLE bot_profile ADD COLUMN IF NOT EXISTS avatar_data TEXT;
    ALTER TABLE bot_profile ADD COLUMN IF NOT EXISTS avatar_hash TEXT;
    ALTER TABLE bot_profile ADD COLUMN IF NOT EXISTS banner_data TEXT;
    ALTER TABLE bot_profile ADD COLUMN IF NOT EXISTS banner_hash TEXT;
    ALTER TABLE bot_profile ADD COLUMN IF NOT EXISTS bio TEXT;
    ALTER TABLE bot_profile ADD COLUMN IF NOT EXISTS username TEXT;
    ALTER TABLE bot_profile ADD COLUMN IF NOT EXISTS status TEXT;
  `);
  ensured.add(pool);
}

async function getProfile(pool) {
  if (!pool) return null;
  try {
    await ensureTable(pool);
    const res = await pool.query(`SELECT * FROM bot_profile WHERE id = 1`);
    return res.rows[0] || null;
  } catch {
    return null;
  }
}

async function saveProfile(pool, patch = {}) {
  await ensureTable(pool);
  const columns = {
    avatar_hash: patch.avatarHash,
    avatar_data: patch.avatarData,
    banner_hash: patch.bannerHash,
    banner_data: patch.bannerData,
    bio: patch.bio,
    username: patch.username,
    status: patch.status,
  };
  const entries = Object.entries(columns).filter(([, value]) => value !== undefined);
  if (!entries.length) return;
  const cols = entries.map(([key]) => key);
  const values = entries.map(([, value]) => value);
  const insertCols = ["id", ...cols].join(", ");
  const placeholders = ["1", ...cols.map((_, index) => `$${index + 1}`)].join(", ");
  const updates = cols.map((col) => `${col} = EXCLUDED.${col}`).join(", ");
  await pool.query(
    `INSERT INTO bot_profile (${insertCols}) VALUES (${placeholders})
     ON CONFLICT (id) DO UPDATE SET ${updates}, updated_at = NOW()`,
    values
  );
}

async function clearProfile(pool, what = "all") {
  if (!pool) return;
  await ensureTable(pool);
  const sets = [];
  const target = String(what || "all").toLowerCase();
  if (target === "all" || target === "avatar" || target === "pfp") sets.push("avatar_data = NULL", "avatar_hash = NULL");
  if (target === "all" || target === "banner") sets.push("banner_data = NULL", "banner_hash = NULL");
  if (target === "all" || target === "bio") sets.push("bio = NULL");
  if (target === "all" || target === "username" || target === "name") sets.push("username = NULL");
  if (target === "all" || target === "status") sets.push("status = NULL");
  if (!sets.length) return;
  await pool.query(`UPDATE bot_profile SET ${sets.join(", ")}, updated_at = NOW() WHERE id = 1`);
}

function toDataUri(buffer) {
  return `data:application/octet-stream;base64,${Buffer.from(buffer).toString("base64")}`;
}

function fromDataUri(uri) {
  const text = String(uri || "");
  const comma = text.indexOf(",");
  return Buffer.from(comma === -1 ? text : text.slice(comma + 1), "base64");
}

function statusPresence(text) {
  return {
    status: "online",
    activities: [{ name: text, type: 1, url: STATUS_URL }],
  };
}

async function getSavedStatus(client) {
  const profile = await getProfile(client?.pool);
  return profile?.status || null;
}

async function applySavedAvatar(client, profile) {
  if (!profile?.avatar_data) return false;
  if (profile.avatar_hash && client.user.avatar === profile.avatar_hash) return false;
  await client.user.setAvatar(fromDataUri(profile.avatar_data));
  if (typeof client.user.fetch === "function") await client.user.fetch(true).catch(() => {});
  await saveProfile(client.pool, { avatarHash: client.user.avatar || "applied" });
  return true;
}

async function applySavedBanner(client, profile) {
  if (!profile?.banner_data) return false;
  if (profile.banner_hash === "applied") return false;
  if (profile.banner_hash && client.user.banner === profile.banner_hash) return false;
  await client.user.setBanner(fromDataUri(profile.banner_data));
  if (typeof client.user.fetch === "function") await client.user.fetch(true).catch(() => {});
  await saveProfile(client.pool, { bannerHash: client.user.banner || "applied" });
  return true;
}

// Apply every saved profile field at startup. Failures are logged and skipped.
async function applyBotProfile(client) {
  const profile = await getProfile(client?.pool);
  if (!profile) return [];
  const applied = [];

  if (profile.username && client.user.username !== profile.username) {
    try {
      await client.user.setUsername(profile.username);
      applied.push(`username -> ${profile.username}`);
    } catch (err) {
      console.error("[bot profile] username apply failed:", err.message);
    }
  }

  try {
    if (await applySavedAvatar(client, profile)) applied.push("avatar applied");
  } catch (err) {
    console.error("[bot profile] avatar apply failed:", err.message);
  }

  try {
    if (await applySavedBanner(client, profile)) applied.push("banner applied");
  } catch (err) {
    console.error("[bot profile] banner apply failed:", err.message);
  }

  if (profile.bio) {
    try {
      await client.rest.patch("/users/@me", { body: { bio: profile.bio } });
      applied.push("bio applied");
    } catch (err) {
      console.error("[bot profile] bio apply failed:", err.message);
    }
  }

  if (profile.status) {
    try {
      client.user.setPresence(statusPresence(profile.status));
      applied.push(`status -> ${profile.status}`);
    } catch (err) {
      console.error("[bot profile] status apply failed:", err.message);
    }
  }

  return applied;
}

module.exports = {
  ensureTable,
  getProfile,
  saveProfile,
  clearProfile,
  toDataUri,
  fromDataUri,
  statusPresence,
  getSavedStatus,
  applySavedAvatar,
  applySavedBanner,
  applyBotProfile,
};
