/* cogs/moderation/store.js — postgres-backed, synchronous cache in front.
 *
 * The moderation handlers run on every message / member event, so reads stay
 * synchronous (defaults + cache) while every mutation is written through to
 * Postgres. hydrate() loads the persisted rows back into the cache on boot.
 */

const schema = require("./schema");

let pool = null;

const configs = new Map();
const cases = new Map();          // guildId -> Map<caseId, case>
const userCases = new Map();      // `${guildId}:${userId}` -> [caseId, ...]
const warns = new Map();          // `${guildId}:${userId}` -> [{ id, caseId, at, expiresAt }]
const notes = new Map();          // `${guildId}:${userId}` -> [{ id, modId, note, at }]
const watchlist = new Map();      // `${guildId}:${userId}` -> { addedBy, reason, at }
const caseCounter = new Map();    // guildId -> next number

function setPool(p) {
  pool = p;
  console.log("[moderation] pool attached:", !!pool);
}
function requirePool() {
  if (!pool) throw new Error("moderation store: pool not attached");
}

/* fire-and-forget persistence — never blocks the sync API */
function persist(promise, label) {
  if (!promise) return;
  Promise.resolve(promise).catch((err) =>
    console.warn(`[moderation] persist ${label} failed:`, err.message)
  );
}
const toDate = (ms) => (ms ? new Date(ms) : null);

function defaultConfig(guildId) {
  return {
    guildId,
    enabled: false,

    /* modlog */
    logChannel: null,
    logBans: null,
    logKicks: null,
    logMutes: null,
    logWarns: null,
    logNotes: null,
    logDeletes: null,
    logEdits: null,
    logJoins: null,
    logLeaves: null,
    logVoice: null,

    /* immune roles */
    immuneRoles: [],       // roles that can't be moderated
    immuneUsers: [],       // users that can't be moderated

    /* mod role (permission to use /mod) */
    modRole: null,
    adminRole: null,

    /* escalation */
    escalation: [],        // [{ warns, action, duration }]

    /* warn expiry */
    warnExpiryDays: 30,    // 0 = never expire

    /* DMs */
    dmOnWarn: true,
    dmOnMute: true,
    dmOnKick: true,
    dmOnBan: true,
    dmOnUnmute: false,
    dmOnUnban: false,

    /* dm templates */
    dmWarn: 'you were warned in **{server}**.\nreason: {reason}\ncase: `{case}`',
    dmMute: 'you were muted in **{server}** for **{duration}**.\nreason: {reason}\ncase: `{case}`',
    dmKick: 'you were kicked from **{server}**.\nreason: {reason}\ncase: `{case}`',
    dmBan: 'you were banned from **{server}**.\nreason: {reason}\ncase: `{case}`',
    dmUnmute: 'your mute in **{server}** was lifted.',
    dmUnban: 'your ban in **{server}** was lifted.',

    /* raid mode */
    raidEnabled: true,
    raidThreshold: 15,
    raidWindowSeconds: 60,
    raidDurationMinutes: 10,
    raidForceCaptcha: true,   // hooks into verification cog if present
    raidLockChannels: true,

    /* automod */
    automodEnabled: true,
    automodRules: ['mention_cap', 'invite'],
    automodMentionCap: 5,
    automodCapsPercent: 70,
    automodCapsMinLength: 12,
    automodSpamCount: 4,
    automodSpamWindow: 6,
    automodWhitelistDomains: ['discord.com', 'discord.gg', 'youtube.com', 'youtu.be', 'tenor.com', 'giphy.com'],
    automodAction: 'warn',   // warn | timeout | none
    automodIgnoreRoles: [],
    automodIgnoreChannels: [],
    automodNewlineMax: 8,
    automodRepeatMax: 12,
    automodBlockedWords: [],

    /* auto ai moderation */
    automodAiEnabled: false,
    automodAiAction: 'warn',       // warn | timeout | flag
    automodAiSensitivity: 'medium', // low | medium | high
    automodAiPrompt: '',

    /* discord native automod */
    discordAutomodEnabled: false,
    discordAutomodKeywords: [],
    discordAutomodPresets: ['profanity', 'slurs'],
    discordAutomodMentionLimit: 6,
    discordAutomodSpam: true,
    discordAutomodAction: 'block',  // block | timeout | alert
    discordAutomodAlertChannel: null,

    updatedAt: Date.now(),
  };
}

/* ═══════════════════════════════════════════════════════════════
   PERSISTENCE HELPERS
   ═══════════════════════════════════════════════════════════════ */
function saveConfig(guildId) {
  if (!pool) return;
  const config = configs.get(guildId);
  if (!config) return;
  persist(
    pool.query(
      `INSERT INTO moderation_config (guild_id, config, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (guild_id) DO UPDATE SET config = $2, updated_at = NOW()`,
      [guildId, JSON.stringify(config)]
    ),
    "config"
  );
}

function saveCase(guildId, c) {
  if (!pool) return;
  persist(
    pool.query(
      `INSERT INTO mod_cases
         (guild_id, case_id, type, target_id, mod_id, reason, duration,
          created_at, expires_at, status, notes, ref_case)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (guild_id, case_id) DO UPDATE
         SET status = $10, notes = $11, expires_at = $9`,
      [
        guildId, c.id, c.type, c.targetId, c.modId, c.reason, c.duration,
        toDate(c.createdAt), toDate(c.expiresAt), c.status,
        JSON.stringify(c.notes || []), c.refCase,
      ]
    ),
    "case"
  );
}

/* ═══════════════════════════════════════════════════════════════
   HYDRATE — load persisted state into the cache on boot
   ═══════════════════════════════════════════════════════════════ */
async function hydrate() {
  requirePool();
  await schema.ensureTables(pool);

  const [cfgRes, caseRes, warnRes, noteRes, watchRes] = await Promise.all([
    pool.query(`SELECT guild_id, config FROM moderation_config`),
    pool.query(`SELECT * FROM mod_cases ORDER BY created_at ASC`),
    pool.query(`SELECT * FROM mod_warns`),
    pool.query(`SELECT * FROM mod_notes ORDER BY created_at ASC`),
    pool.query(`SELECT * FROM mod_watchlist`),
  ]);

  configs.clear();
  cases.clear();
  userCases.clear();
  warns.clear();
  notes.clear();
  watchlist.clear();
  caseCounter.clear();

  for (const row of cfgRes.rows) {
    configs.set(String(row.guild_id), {
      ...defaultConfig(String(row.guild_id)),
      ...(row.config || {}),
    });
  }

  for (const r of caseRes.rows) {
    const guildId = String(r.guild_id);
    if (!cases.has(guildId)) cases.set(guildId, new Map());
    const c = {
      id: r.case_id,
      guildId,
      type: r.type,
      targetId: r.target_id,
      modId: r.mod_id,
      reason: r.reason || "no reason provided",
      duration: r.duration != null ? Number(r.duration) : null,
      createdAt: r.created_at ? new Date(r.created_at).getTime() : Date.now(),
      expiresAt: r.expires_at ? new Date(r.expires_at).getTime() : null,
      status: r.status || "active",
      notes: Array.isArray(r.notes) ? r.notes : [],
      refCase: r.ref_case || null,
    };
    cases.get(guildId).set(c.id, c);

    const key = `${guildId}:${c.targetId}`;
    if (!userCases.has(key)) userCases.set(key, []);
    userCases.get(key).unshift(c.id);

    const n = Number(String(c.id).replace(/\D/g, "")) || 0;
    if (n > (caseCounter.get(guildId) || 0)) caseCounter.set(guildId, n);
  }
  for (const list of userCases.values()) list.sort().reverse();

  for (const r of warnRes.rows) {
    const key = `${r.guild_id}:${r.user_id}`;
    if (!warns.has(key)) warns.set(key, []);
    warns.get(key).push({
      id: r.case_id,
      caseId: r.case_id,
      modId: r.mod_id,
      reason: r.reason,
      at: r.created_at ? new Date(r.created_at).getTime() : Date.now(),
      expiresAt: r.expires_at ? new Date(r.expires_at).getTime() : null,
    });
  }

  for (const r of noteRes.rows) {
    const key = `${r.guild_id}:${r.user_id}`;
    if (!notes.has(key)) notes.set(key, []);
    notes.get(key).unshift({
      id: r.id,
      modId: r.mod_id,
      note: r.note,
      at: r.created_at ? new Date(r.created_at).getTime() : Date.now(),
    });
  }

  for (const r of watchRes.rows) {
    watchlist.set(`${r.guild_id}:${r.user_id}`, {
      addedBy: r.mod_id,
      reason: r.reason,
      at: r.created_at ? new Date(r.created_at).getTime() : Date.now(),
    });
  }

  console.log(
    `[moderation] hydrated ${cfgRes.rowCount} config(s), ${caseRes.rowCount} case(s), ` +
    `${warnRes.rowCount} warn(s), ${noteRes.rowCount} note(s), ${watchRes.rowCount} watched`
  );
}

module.exports = {
  setPool,
  ensureTables: () => schema.ensureTables(pool),
  hydrate,

  /* ── config ── */
  getConfig(guildId) {
    guildId = String(guildId);
    if (!configs.has(guildId)) {
      configs.set(guildId, defaultConfig(guildId));
    }
    return configs.get(guildId);
  },
  updateConfig(guildId, patch) {
    guildId = String(guildId);
    const c = this.getConfig(guildId);
    Object.assign(c, patch, { updatedAt: Date.now() });
    saveConfig(guildId);
    return c;
  },
  resetConfig(guildId) {
    guildId = String(guildId);
    configs.set(guildId, defaultConfig(guildId));
    if (pool) {
      persist(
        pool.query(`DELETE FROM moderation_config WHERE guild_id = $1`, [guildId]),
        "config reset"
      );
    }
    return configs.get(guildId);
  },

  /* ── cases ── */
  nextCaseId(guildId) {
    guildId = String(guildId);
    const n = (caseCounter.get(guildId) || 0) + 1;
    caseCounter.set(guildId, n);
    return `MC-${String(n).padStart(4, '0')}`;
  },
  createCase(guildId, data) {
    guildId = String(guildId);
    if (!cases.has(guildId)) cases.set(guildId, new Map());
    const id = this.nextCaseId(guildId);
    const c = {
      id, guildId,
      type: data.type,
      targetId: data.targetId,
      modId: data.modId,
      reason: data.reason || 'no reason provided',
      duration: data.duration || null,
      createdAt: Date.now(),
      expiresAt: data.duration ? Date.now() + data.duration : null,
      status: 'active',
      notes: [],
      refCase: data.refCase || null,
    };
    cases.get(guildId).set(id, c);
    const key = `${guildId}:${data.targetId}`;
    if (!userCases.has(key)) userCases.set(key, []);
    userCases.get(key).unshift(id);
    saveCase(guildId, c);
    return c;
  },
  getCase(guildId, caseId) {
    return cases.get(String(guildId))?.get(caseId) || null;
  },
  updateCase(guildId, caseId, patch) {
    guildId = String(guildId);
    const c = this.getCase(guildId, caseId);
    if (!c) return null;
    Object.assign(c, patch);
    saveCase(guildId, c);
    return c;
  },
  listCases(guildId, filter = {}) {
    const all = [...(cases.get(String(guildId))?.values() || [])];
    let out = all;
    if (filter.targetId) out = out.filter(c => c.targetId === filter.targetId);
    if (filter.modId)    out = out.filter(c => c.modId === filter.modId);
    if (filter.type)     out = out.filter(c => c.type === filter.type);
    if (filter.status)   out = out.filter(c => c.status === filter.status);
    return out.slice(0, filter.limit || 25);
  },
  recentCases(guildId, limit = 25) {
    return [...(cases.get(String(guildId))?.values() || [])]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  },
  caseCount(guildId) {
    return cases.get(String(guildId))?.size || 0;
  },

  /* ── warns ── */
  addWarn(guildId, userId, warn) {
    guildId = String(guildId);
    const key = `${guildId}:${userId}`;
    if (!warns.has(key)) warns.set(key, []);
    const list = warns.get(key);
    const config = this.getConfig(guildId);
    const expiresAt = config.warnExpiryDays > 0 ? Date.now() + config.warnExpiryDays * 86400000 : null;
    const entry = { id: warn.caseId, caseId: warn.caseId, modId: warn.modId, reason: warn.reason, at: Date.now(), expiresAt };
    list.push(entry);
    if (pool) {
      persist(
        pool.query(
          `INSERT INTO mod_warns (guild_id, user_id, case_id, mod_id, reason, created_at, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (guild_id, user_id, case_id) DO UPDATE
             SET mod_id = $4, reason = $5, expires_at = $7`,
          [guildId, userId, entry.caseId, entry.modId || null, entry.reason || null,
           toDate(entry.at), toDate(entry.expiresAt)]
        ),
        "warn"
      );
    }
    return entry;
  },
  removeWarn(guildId, userId, caseId) {
    guildId = String(guildId);
    const key = `${guildId}:${userId}`;
    const list = warns.get(key) || [];
    const idx = list.findIndex(w => w.caseId === caseId);
    if (idx === -1) return false;
    list.splice(idx, 1);
    if (pool) {
      persist(
        pool.query(
          `DELETE FROM mod_warns WHERE guild_id = $1 AND user_id = $2 AND case_id = $3`,
          [guildId, userId, caseId]
        ),
        "warn delete"
      );
    }
    return true;
  },
  listWarns(guildId, userId) {
    const key = `${String(guildId)}:${userId}`;
    const list = warns.get(key) || [];
    const now = Date.now();
    const active = list.filter(w => !w.expiresAt || w.expiresAt > now);
    const expired = list.filter(w => w.expiresAt && w.expiresAt <= now);
    return { active, expired, all: list };
  },
  countActiveWarns(guildId, userId) {
    return this.listWarns(guildId, userId).active.length;
  },

  /* ── notes ── */
  addNote(guildId, userId, note) {
    guildId = String(guildId);
    const key = `${guildId}:${userId}`;
    if (!notes.has(key)) notes.set(key, []);
    const entry = { id: `NOTE-${Date.now().toString(36)}`, ...note, at: Date.now() };
    notes.get(key).unshift(entry);
    if (pool) {
      persist(
        pool.query(
          `INSERT INTO mod_notes (id, guild_id, user_id, mod_id, note, created_at)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (id) DO NOTHING`,
          [entry.id, guildId, userId, entry.modId || null, entry.note || null, toDate(entry.at)]
        ),
        "note"
      );
    }
    return entry;
  },
  listNotes(guildId, userId) {
    return notes.get(`${String(guildId)}:${userId}`) || [];
  },

  /* ── watchlist ── */
  watch(guildId, userId, data) {
    guildId = String(guildId);
    const key = `${guildId}:${userId}`;
    const entry = { addedBy: data.modId, reason: data.reason, at: Date.now() };
    watchlist.set(key, entry);
    if (pool) {
      persist(
        pool.query(
          `INSERT INTO mod_watchlist (guild_id, user_id, mod_id, reason, created_at)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (guild_id, user_id) DO UPDATE SET mod_id = $3, reason = $4`,
          [guildId, userId, entry.addedBy || null, entry.reason || null, toDate(entry.at)]
        ),
        "watch"
      );
    }
  },
  unwatch(guildId, userId) {
    guildId = String(guildId);
    const key = `${guildId}:${userId}`;
    const had = watchlist.delete(key);
    if (had && pool) {
      persist(
        pool.query(`DELETE FROM mod_watchlist WHERE guild_id = $1 AND user_id = $2`, [guildId, userId]),
        "unwatch"
      );
    }
    return had;
  },
  isWatched(guildId, userId) {
    return watchlist.has(`${String(guildId)}:${userId}`);
  },
  listWatchlist(guildId) {
    guildId = String(guildId);
    const out = [];
    for (const [k, v] of watchlist) {
      const [gid, uid] = k.split(':');
      if (gid === guildId) out.push({ userId: uid, ...v });
    }
    return out;
  },

  /* ── stats ── */
  stats(guildId) {
    guildId = String(guildId);
    const all = [...(cases.get(guildId)?.values() || [])];
    const byType = {};
    for (const c of all) byType[c.type] = (byType[c.type] || 0) + 1;
    const activeWarns = [...warns.entries()]
      .filter(([k]) => k.startsWith(`${guildId}:`))
      .reduce((n, [, list]) => n + list.filter(w => !w.expiresAt || w.expiresAt > Date.now()).length, 0);
    const topMods = {};
    for (const c of all) if (c.modId) topMods[c.modId] = (topMods[c.modId] || 0) + 1;
    return {
      total: all.length,
      byType,
      activeWarns,
      topMods: Object.entries(topMods).sort((a, b) => b[1] - a[1]).slice(0, 5),
    };
  },
};
