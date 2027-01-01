// utils/preferences.js
// Per-user reply preferences: embed colour, embed style (cubed / circular /
// text), AI embed toggle, temperature, media consent and private replies.
// Preferences are applied to command replies by wrapping interaction methods.

const { EmbedBuilder, MessageFlags } = require("discord.js");

const ensured = new WeakSet();

const STYLES = ["default", "cubed", "circular", "text"];

const DEFAULT_PREFERENCES = Object.freeze({
  embedColor: null,
  embedStyle: "default",
  aiEmbed: false,
  temperature: 0.75,
  mediaConsent: false,
  privateReplies: false,
});

const FRAMES = {
  cubed: { tl: "┌", tr: "┐", bl: "└", br: "┘", mark: "▣" },
  circular: { tl: "╭", tr: "╮", bl: "╰", br: "╯", mark: "◉" },
};

async function ensureTables(pool) {
  if (!pool || ensured.has(pool)) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id BIGINT PRIMARY KEY,
      embed_color TEXT,
      embed_style TEXT DEFAULT 'default',
      ai_embed BOOLEAN DEFAULT FALSE,
      temperature REAL DEFAULT 0.75,
      media_consent BOOLEAN DEFAULT FALSE,
      private_replies BOOLEAN DEFAULT FALSE,
      updated_at TIMESTAMP DEFAULT NOW()
    );
    ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS embed_color TEXT;
    ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS embed_style TEXT DEFAULT 'default';
    ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS ai_embed BOOLEAN DEFAULT FALSE;
    ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS temperature REAL DEFAULT 0.75;
    ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS media_consent BOOLEAN DEFAULT FALSE;
    ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS private_replies BOOLEAN DEFAULT FALSE;
  `);
  // Carry old premium settings over once, if the old table still exists.
  try {
    await pool.query(`
      DO $$
      BEGIN
        IF to_regclass('public.user_premium') IS NOT NULL THEN
          INSERT INTO user_preferences (user_id, embed_color, embed_style, ai_embed, temperature)
          SELECT DISTINCT ON (user_id)
            user_id,
            CASE WHEN embed_color IS NOT NULL AND lower(embed_color) <> '7c7ce0' THEN lower(embed_color) ELSE NULL END,
            'default',
            COALESCE(embed_mode, FALSE),
            COALESCE(temperature, 0.75)
          FROM user_premium
          WHERE server_id IS NULL OR server_id = 0
          ORDER BY user_id
          ON CONFLICT (user_id) DO NOTHING;
        END IF;
      END $$;
    `);
  } catch {}
  ensured.add(pool);
}

function normalizeHex(value) {
  if (value === null || value === undefined) return null;
  const hex = String(value).trim().replace(/^#/, "").toLowerCase();
  return /^[0-9a-f]{6}$/.test(hex) ? hex : null;
}

function rowToPreferences(row) {
  if (!row) return { ...DEFAULT_PREFERENCES };
  const temp = Number(row.temperature);
  return {
    embedColor: normalizeHex(row.embed_color),
    embedStyle: STYLES.includes(row.embed_style) ? row.embed_style : "default",
    aiEmbed: Boolean(row.ai_embed),
    temperature: Number.isFinite(temp) ? Math.min(2, Math.max(0.1, temp)) : 0.75,
    mediaConsent: Boolean(row.media_consent),
    privateReplies: Boolean(row.private_replies),
  };
}

async function getPreferences(pool, userId) {
  if (!pool || !userId) return { ...DEFAULT_PREFERENCES };
  try {
    await ensureTables(pool);
    const res = await pool.query(
      `SELECT embed_color, embed_style, ai_embed, temperature, media_consent, private_replies
       FROM user_preferences WHERE user_id = $1`,
      [String(userId)]
    );
    return rowToPreferences(res.rows[0]);
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

async function setPreferences(pool, userId, patch = {}) {
  await ensureTables(pool);
  const current = await getPreferences(pool, userId);
  const merged = { ...current };
  for (const key of Object.keys(DEFAULT_PREFERENCES)) {
    if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== undefined) merged[key] = patch[key];
  }
  const hex = normalizeHex(merged.embedColor);
  const style = STYLES.includes(merged.embedStyle) ? merged.embedStyle : "default";
  const rawTemp = Number(merged.temperature);
  const temp = Number.isFinite(rawTemp) ? Math.min(2, Math.max(0.1, rawTemp)) : 0.75;
  const next = {
    embedColor: hex,
    embedStyle: style,
    aiEmbed: Boolean(merged.aiEmbed),
    temperature: temp,
    mediaConsent: Boolean(merged.mediaConsent),
    privateReplies: Boolean(merged.privateReplies),
  };
  await pool.query(
    `INSERT INTO user_preferences
       (user_id, embed_color, embed_style, ai_embed, temperature, media_consent, private_replies, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       embed_color = $2, embed_style = $3, ai_embed = $4, temperature = $5,
       media_consent = $6, private_replies = $7, updated_at = NOW()`,
    [String(userId), next.embedColor, next.embedStyle, next.aiEmbed, next.temperature, next.mediaConsent, next.privateReplies]
  );
  return next;
}

async function resetPreferences(pool, userId) {
  if (!pool || !userId) return { ...DEFAULT_PREFERENCES };
  await ensureTables(pool);
  await pool.query(`DELETE FROM user_preferences WHERE user_id = $1`, [String(userId)]);
  return { ...DEFAULT_PREFERENCES };
}

async function hasMediaConsent(pool, userId) {
  const prefs = await getPreferences(pool, userId);
  return prefs.mediaConsent === true;
}

function toEmbedData(embed) {
  if (!embed) return null;
  try {
    if (typeof embed.toJSON === "function") return embed.toJSON();
    return embed;
  } catch {
    return null;
  }
}

function embedToText(embed) {
  const data = toEmbedData(embed);
  if (!data) return "";
  const parts = [];
  if (data.title) parts.push(`**${data.title}**`);
  if (data.description) parts.push(String(data.description));
  for (const field of data.fields || []) {
    if (field && (field.name || field.value)) parts.push(`**${field.name || ""}**\n${field.value || ""}`);
  }
  if (data.footer && data.footer.text) parts.push(`-# ${data.footer.text}`);
  if (data.url) parts.push(data.url);
  return parts.filter(Boolean).join("\n");
}

function decorateEmbed(embed, prefs) {
  const data = toEmbedData(embed);
  if (!data) return embed;
  let next;
  try {
    next = new EmbedBuilder(data);
  } catch {
    return embed;
  }

  if (prefs.embedColor) {
    const color = parseInt(prefs.embedColor, 16);
    if (Number.isFinite(color)) next.setColor(color);
  }

  const style = prefs.embedStyle;
  if (style === "cubed" || style === "circular") {
    const frame = FRAMES[style];
    if (data.title) {
      const cleanTitle = String(data.title).replace(/^[▣◉]\s*/, "");
      next.setTitle(`${frame.mark} ${cleanTitle}`.slice(0, 256));
    }
    if (data.description) {
      const text = String(data.description);
      const alreadyFramed = /^[┌╭]─{18}[┐╮]\n/.test(text);
      if (text.length <= 4040 && !alreadyFramed) {
        const top = `${frame.tl}${"─".repeat(18)}${frame.tr}`;
        const bottom = `${frame.bl}${"─".repeat(18)}${frame.br}`;
        next.setDescription(`${top}\n${text}\n${bottom}`);
      }
    }
  }
  return next;
}

function applyPayloadPreferences(payload, prefs, options = {}) {
  if (!prefs) return payload;
  const privateOn = Boolean(options.allowPrivate && prefs.privateReplies);

  if (typeof payload === "string") {
    return privateOn ? { content: payload, flags: MessageFlags.Ephemeral } : payload;
  }
  if (!payload || typeof payload !== "object") return payload;
  const proto = Object.getPrototypeOf(payload);
  if (proto !== Object.prototype && proto !== null) return payload;

  const style = STYLES.includes(prefs.embedStyle) ? prefs.embedStyle : "default";
  const next = { ...payload };

  if (Array.isArray(next.embeds) && next.embeds.length) {
    if (style === "text") {
      const parts = [];
      if (next.content) parts.push(String(next.content));
      for (const embed of next.embeds) {
        const text = embedToText(embed);
        if (text) parts.push(text);
      }
      next.content = parts.join("\n\n").slice(0, 2000);
      delete next.embeds;
    } else {
      try {
        next.embeds = next.embeds.map((embed) => decorateEmbed(embed, prefs));
      } catch {}
    }
  }

  if (privateOn) {
    let num = 0;
    if (Array.isArray(next.flags)) num = next.flags.reduce((a, b) => a | Number(b || 0), 0);
    else if (next.flags !== undefined) num = Number(next.flags) || 0;
    if (next.ephemeral) num |= MessageFlags.Ephemeral;
    num |= MessageFlags.Ephemeral;
    next.flags = num;
  }
  return next;
}

function installPreferenceHooks(interaction, prefs) {
  if (!interaction) return;
  interaction.__prefs = prefs || interaction.__prefs || { ...DEFAULT_PREFERENCES };
  if (interaction.__prefsHooks) return;
  interaction.__prefsHooks = true;

  const hook = (name, options) => {
    const original = interaction[name];
    if (typeof original !== "function") return;
    interaction[name] = function (payload, ...rest) {
      let next = payload;
      try {
        next = applyPayloadPreferences(payload, this.__prefs, options);
      } catch {
        next = payload;
      }
      return original.call(this, next, ...rest);
    };
  };

  hook("reply", { allowPrivate: true });
  hook("editReply", {});
  hook("followUp", { allowPrivate: true });
  hook("update", {});

  const originalDefer = interaction.deferReply;
  if (typeof originalDefer === "function" && !interaction.isPrefix) {
    interaction.deferReply = function (options = {}, ...rest) {
      let next = options;
      try {
        if (this.__prefs && this.__prefs.privateReplies) {
          if (options && typeof options === "object") {
            next = { ...options };
            const base = Array.isArray(next.flags)
              ? next.flags.reduce((a, b) => a | Number(b || 0), 0)
              : Number(next.flags || 0);
            next.flags = base | MessageFlags.Ephemeral;
          } else {
            next = { flags: MessageFlags.Ephemeral };
          }
        }
      } catch {}
      return originalDefer.call(this, next, ...rest);
    };
  }
}

module.exports = {
  STYLES,
  DEFAULT_PREFERENCES,
  ensureTables,
  normalizeHex,
  getPreferences,
  setPreferences,
  resetPreferences,
  hasMediaConsent,
  embedToText,
  decorateEmbed,
  applyPayloadPreferences,
  installPreferenceHooks,
};
