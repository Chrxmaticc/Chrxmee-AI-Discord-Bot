// utils/preferences.js
// Per-user reply preferences: embed colour, embed style (default / cubed /
// circular / text), calm yes-no colours, AI embed toggle, temperature, media
// consent and private replies.
//
// "circular" renders replies as rounded Components V2 boxes with a color bar
// (like the rounded embed style in Discord), instead of normal embeds.
// Preferences are applied to command replies by wrapping interaction methods.

const {
  EmbedBuilder, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder,
  MediaGalleryBuilder, MediaGalleryItemBuilder, ActionRowBuilder,
} = require("discord.js");

const ensured = new WeakSet();

const V2 = MessageFlags.IsComponentsV2;

const STYLES = ["default", "cubed", "circular", "text"];

// calm colors for yes / no replies
const CALM_GREEN = 0x8fc866;
const CALM_RED = 0xe57373;

const YES_COLORS = new Set([
  0x57f287, 0x00ff00, 0x22c55e, 0x2ecc71, 0x00c853, 0x4caf50, 0x28a745, CALM_GREEN,
]);
const NO_COLORS = new Set([
  0xff3b3b, 0xff0000, 0xef4444, 0xed4245, 0xdc2626, 0xb91c1c, 0xff4444, 0xff4d4d, 0xd9534f, CALM_RED,
]);

const DEFAULT_PREFERENCES = Object.freeze({
  embedColor: null,
  embedStyle: "default",
  statusColors: true,
  aiEmbed: false,
  temperature: 0.75,
  mediaConsent: false,
  privateReplies: false,
});

// cubed style: a 3D cube made from block characters. The top and bottom
// faces are fixed width. Plain content lines get a left wall, but markdown
// blocks (headings, quotes, subtext, lists and code blocks) must stay at the
// start of the line so Discord renders them correctly.
const CUBE_WIDTH = 24;
const CUBE_MARK = "▣";
const CUBE_WALL = "▐ ";
const CUBE_TOP = `${"▄".repeat(CUBE_WIDTH + 1)}\n▛${"▀".repeat(CUBE_WIDTH)}▜`;
const CUBE_BOTTOM = `▙${"▄".repeat(CUBE_WIDTH)}▟\n${"▀".repeat(CUBE_WIDTH)}▘`;
const CUBE_FENCE = /^(`{3,}|~{3,})/;
const CUBE_MARKDOWN_BLOCK = /^\s*(?:#{1,6}\s|>|-#\s|[-+*]\s|\d+[.)]\s)/;

function prefixCubeLines(text) {
  const lines = String(text ?? "").split("\n");
  const out = [];
  let fence = null;
  for (const line of lines) {
    const fenceMatch = line.trim().match(CUBE_FENCE);
    if (fenceMatch) {
      const kind = fenceMatch[1][0];
      if (!fence) fence = kind;
      else if (fence === kind) fence = null;
      out.push(line);
      continue;
    }
    if (fence) {
      out.push(line);
      continue;
    }
    if (!line.trim()) {
      out.push("▐");
      continue;
    }
    if (CUBE_MARKDOWN_BLOCK.test(line)) {
      out.push(line);
      continue;
    }
    out.push(`${CUBE_WALL}${line}`);
  }
  return out.join("\n");
}

function isCubeContainer(json) {
  const first = json?.components?.[0];
  return Boolean(first && first.type === 10 && first.content === CUBE_TOP);
}

async function ensureTables(pool) {
  if (!pool || ensured.has(pool)) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id BIGINT PRIMARY KEY,
      embed_color TEXT,
      embed_style TEXT DEFAULT 'default',
      status_colors BOOLEAN DEFAULT TRUE,
      ai_embed BOOLEAN DEFAULT FALSE,
      temperature REAL DEFAULT 0.75,
      media_consent BOOLEAN DEFAULT FALSE,
      private_replies BOOLEAN DEFAULT FALSE,
      updated_at TIMESTAMP DEFAULT NOW()
    );
    ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS embed_color TEXT;
    ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS embed_style TEXT DEFAULT 'default';
    ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS status_colors BOOLEAN DEFAULT TRUE;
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
    statusColors: row.status_colors === null || row.status_colors === undefined ? true : Boolean(row.status_colors),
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
      `SELECT embed_color, embed_style, status_colors, ai_embed, temperature, media_consent, private_replies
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
    statusColors: merged.statusColors !== false,
    aiEmbed: Boolean(merged.aiEmbed),
    temperature: temp,
    mediaConsent: Boolean(merged.mediaConsent),
    privateReplies: Boolean(merged.privateReplies),
  };
  await pool.query(
    `INSERT INTO user_preferences
       (user_id, embed_color, embed_style, status_colors, ai_embed, temperature, media_consent, private_replies, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       embed_color = $2, embed_style = $3, status_colors = $4, ai_embed = $5, temperature = $6,
       media_consent = $7, private_replies = $8, updated_at = NOW()`,
    [
      String(userId), next.embedColor, next.embedStyle, next.statusColors, next.aiEmbed,
      next.temperature, next.mediaConsent, next.privateReplies,
    ]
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

/* ─────────────── colors ─────────────── */

function parseColor(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value & 0xffffff;
  const s = String(value).trim();
  if (/^#?[0-9a-f]{6}$/i.test(s)) return parseInt(s.replace("#", ""), 16);
  return null;
}

function classifyColor(value) {
  const color = parseColor(value);
  if (color === null) return "other";
  if (YES_COLORS.has(color)) return "yes";
  if (NO_COLORS.has(color)) return "no";
  return "other";
}

function customColorOf(prefs) {
  if (!prefs || !prefs.embedColor) return null;
  const color = parseInt(prefs.embedColor, 16);
  return Number.isFinite(color) ? color : null;
}

// calm yes/no colors win while the setting is on.
// when it is off, the custom embed color always wins.
function resolveColor(original, prefs) {
  const custom = customColorOf(prefs);
  const kind = classifyColor(original);
  const calmOn = !prefs || prefs.statusColors !== false;
  if (kind === "yes" || kind === "no") {
    if (calmOn) return kind === "yes" ? CALM_GREEN : CALM_RED;
    if (custom !== null) return custom;
    return parseColor(original);
  }
  if (custom !== null) return custom;
  return parseColor(original);
}

/* ─────────────── embeds ─────────────── */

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

  const color = resolveColor(data.color, prefs);
  if (color !== null) {
    try { next.setColor(color); } catch {}
  }

  const style = prefs.embedStyle;
  if (style === "cubed") {
    if (data.title) {
      const cleanTitle = String(data.title).replace(/^[▣◉]\s*/, "");
      next.setTitle(`${CUBE_MARK} ${cleanTitle}`.slice(0, 256));
    }
    if (data.description && !String(data.description).startsWith("▄▄▄")) {
      const framed = `${CUBE_TOP}\n${prefixCubeLines(data.description)}\n${CUBE_BOTTOM}`;
      if (framed.length <= 4096) {
        next.setDescription(framed);
      } else {
        next.setDescription(`${CUBE_TOP}\n${prefixCubeLines(String(data.description).slice(0, 3800))}\n${CUBE_BOTTOM}`);
      }
    }
  }
  return next;
}

/* ─────────────── components v2 containers ─────────────── */

function toJSONSafe(component) {
  if (!component) return null;
  try {
    return typeof component.toJSON === "function" ? component.toJSON() : component;
  } catch {
    return null;
  }
}

function isContainer(component) {
  const json = toJSONSafe(component);
  return Boolean(json && json.type === 17);
}

function recolorContainer(component, prefs) {
  const json = toJSONSafe(component);
  if (!json || json.type !== 17) return component;
  const color = resolveColor(json.accent_color, prefs);
  if (color === null || color === json.accent_color) return component;
  try {
    return new ContainerBuilder({ ...json, accent_color: color });
  } catch {
    return component;
  }
}

function cubeifyChild(child) {
  if (!child || typeof child !== "object") return child;
  if (child.type === 10 && typeof child.content === "string") {
    const next = prefixCubeLines(child.content);
    return { ...child, content: next.length <= 4000 ? next : child.content };
  }
  if (child.type === 9 && Array.isArray(child.components)) {
    return {
      ...child,
      components: child.components.map((c) => (c && c.type === 10 ? cubeifyChild(c) : c)),
    };
  }
  return child;
}

// turns an existing components-v2 container into a cube: cube caps at the top
// and bottom, and a wall on the left of every text line.
function cubeifyContainer(component, prefs) {
  const json = toJSONSafe(component);
  if (!json || json.type !== 17) return component;
  const color = resolveColor(json.accent_color, prefs);
  if (isCubeContainer(json)) {
    if (color === null || color === json.accent_color) return component;
    try {
      return new ContainerBuilder({ ...json, accent_color: color });
    } catch {
      return component;
    }
  }
  try {
    const children = Array.isArray(json.components) ? json.components : [];
    if (children.length > 36) return recolorContainer(component, prefs);
    const capped = [
      new TextDisplayBuilder().setContent(CUBE_TOP).toJSON(),
      ...children.map(cubeifyChild),
      new TextDisplayBuilder().setContent(CUBE_BOTTOM).toJSON(),
    ];
    const nextJson = { ...json, components: capped };
    if (color !== null) nextJson.accent_color = color;
    return new ContainerBuilder(nextJson);
  } catch {
    return recolorContainer(component, prefs);
  }
}

function textFromNode(node) {
  if (!node) return [];
  if (Array.isArray(node)) return node.flatMap(textFromNode);
  const parts = [];
  if (node.type === 10) {
    if (node.content) parts.push(String(node.content));
  } else if (node.type === 12) {
    for (const item of node.items || []) {
      if (item?.media?.url) parts.push(String(item.media.url));
    }
  } else if (Array.isArray(node.components) && node.type !== 1) {
    parts.push(...textFromNode(node.components));
  }
  return parts;
}

function actionRowsFromContainer(json) {
  const rows = [];
  for (const child of json.components || []) {
    if (child && child.type === 1) {
      try { rows.push(new ActionRowBuilder(child)); } catch {}
    }
  }
  return rows;
}

const MAX_TEXT = 3900;

function chunkText(text, limit = MAX_TEXT) {
  const s = String(text ?? "");
  if (!s) return [];
  if (s.length <= limit) return [s];
  const chunks = [];
  let rest = s;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < limit * 0.5) cut = limit;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function packBlocks(blocks) {
  const out = [];
  let cur = "";
  for (const raw of blocks) {
    const block = String(raw ?? "").trim();
    if (!block) continue;
    if (block.length > MAX_TEXT) {
      if (cur) { out.push(cur); cur = ""; }
      out.push(...chunkText(block));
      continue;
    }
    if (!cur) { cur = block; continue; }
    if (cur.length + 2 + block.length <= MAX_TEXT) cur += `\n\n${block}`;
    else { out.push(cur); cur = block; }
  }
  if (cur) out.push(cur);
  return out;
}

function isMediaUrl(url) {
  return typeof url === "string" && (/^https?:\/\//i.test(url) || url.startsWith("attachment://"));
}

function addTextDisplay(container, text) {
  for (const chunk of chunkText(text)) {
    if (!chunk.trim()) continue;
    try { container.addTextDisplayComponents(new TextDisplayBuilder().setContent(chunk)); } catch {}
  }
}

// turns one embed into a rounded container with an accent color bar.
// with the cube flag, the content also gets the 3D cube frame.
function buildContainerFromEmbed(embed, prefs, leadingText, options = {}) {
  const cube = Boolean(options.cube);
  const data = toEmbedData(embed);
  if (!data) return null;
  const container = new ContainerBuilder();
  const color = resolveColor(data.color, prefs);
  if (color !== null) {
    try { container.setAccentColor(color); } catch {}
  }

  const blocks = [];
  if (leadingText) blocks.push(String(leadingText));
  if (data.author?.name) blocks.push(`-# ${data.author.name}`);
  if (data.title) {
    const cleanTitle = String(data.title).replace(/^[▣◉]\s*/, "");
    const title = cube ? `${CUBE_MARK} ${cleanTitle}` : cleanTitle;
    blocks.push(`## ${title}${data.url ? `\n-# ${data.url}` : ""}`);
  } else if (data.url) {
    blocks.push(`-# ${data.url}`);
  }
  if (data.description) blocks.push(String(data.description));
  for (const field of data.fields || []) {
    if (field && (field.name || field.value)) blocks.push(`**${field.name || ""}**\n${field.value || ""}`);
  }
  if (data.footer?.text) blocks.push(`-# ${data.footer.text}`);
  if (data.timestamp) {
    const ms = new Date(data.timestamp).getTime();
    if (Number.isFinite(ms)) blocks.push(`-# <t:${Math.floor(ms / 1000)}:f>`);
  }

  const chunks = packBlocks(blocks);
  const bodyChunks = cube ? chunks.map((chunk) => prefixCubeLines(chunk)) : chunks;
  if (cube) {
    try { container.addTextDisplayComponents(new TextDisplayBuilder().setContent(CUBE_TOP)); } catch {}
  }
  if (!bodyChunks.length) {
    addTextDisplay(container, cube ? prefixCubeLines("\u200b") : "\u200b");
  }

  const thumbUrl = data.thumbnail?.url;
  let start = 0;
  if (isMediaUrl(thumbUrl) && bodyChunks.length && bodyChunks[0].length <= 4000) {
    try {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(bodyChunks[0]))
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbUrl))
      );
      start = 1;
    } catch { start = 0; }
  }
  for (let i = start; i < bodyChunks.length; i++) addTextDisplay(container, bodyChunks[i]);

  const imageUrl = data.image?.url;
  if (isMediaUrl(imageUrl)) {
    try {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(imageUrl))
      );
    } catch {}
  }

  if (cube) {
    try { container.addTextDisplayComponents(new TextDisplayBuilder().setContent(CUBE_BOTTOM)); } catch {}
  }

  if (!(container.toJSON().components || []).length) {
    addTextDisplay(container, "\u200b");
  }
  return container;
}

function buildTextContainer(content, prefs, options = {}) {
  const cube = Boolean(options.cube);
  const container = new ContainerBuilder();
  const color = resolveColor(0x5b7fd4, prefs);
  if (color !== null) {
    try { container.setAccentColor(color); } catch {}
  }
  if (cube) {
    try { container.addTextDisplayComponents(new TextDisplayBuilder().setContent(CUBE_TOP)); } catch {}
    addTextDisplay(container, prefixCubeLines(String(content || "\u200b")));
    try { container.addTextDisplayComponents(new TextDisplayBuilder().setContent(CUBE_BOTTOM)); } catch {}
  } else {
    addTextDisplay(container, content);
  }
  if (!(container.toJSON().components || []).length) addTextDisplay(container, "\u200b");
  return container;
}

/* ─────────────── payload transform ─────────────── */

function flagsToNumber(flags) {
  if (flags === undefined || flags === null) return 0;
  if (Array.isArray(flags)) return flags.reduce((a, b) => a | Number(b || 0), 0);
  return Number(flags) || 0;
}

function applyPayloadPreferences(payload, prefs, options = {}) {
  if (!prefs) return payload;
  const privateOn = Boolean(options.allowPrivate && prefs.privateReplies);

  if (typeof payload === "string") payload = { content: payload };
  if (!payload || typeof payload !== "object") return payload;
  const proto = Object.getPrototypeOf(payload);
  if (proto !== Object.prototype && proto !== null) return payload;

  const style = STYLES.includes(prefs.embedStyle) ? prefs.embedStyle : "default";
  const next = { ...payload };
  const hadFlags = next.flags !== undefined;
  let flags = flagsToNumber(next.flags);

  /* existing Components V2 containers */
  const containers = [];
  const actionRows = [];
  const extracted = [];
  if (Array.isArray(next.components)) {
    for (const comp of next.components) {
      if (isContainer(comp)) {
        const json = toJSONSafe(comp);
        if (style === "text") {
          extracted.push(...textFromNode(json).filter(Boolean));
          actionRows.push(...actionRowsFromContainer(json));
        } else if (style === "cubed") {
          containers.push(cubeifyContainer(comp, prefs));
        } else {
          containers.push(recolorContainer(comp, prefs));
        }
      } else if (comp) {
        actionRows.push(comp);
      }
    }
  }

  const embeds = Array.isArray(next.embeds) ? next.embeds : [];
  const content = typeof next.content === "string" ? next.content : "";
  const isPoll = Boolean(next.poll);

  if (style === "text") {
    const parts = [];
    if (content) parts.push(content);
    if (!isPoll) {
      for (const embed of embeds) {
        const text = embedToText(embed);
        if (text) parts.push(text);
      }
    }
    for (const text of extracted) if (text) parts.push(text);
    const joined = parts.filter(Boolean).join("\n\n");
    if (joined) next.content = joined.slice(0, 2000);
    else delete next.content;
    delete next.embeds;
    flags &= ~V2;
    if (actionRows.length) next.components = actionRows;
    else if (Array.isArray(next.components)) delete next.components;
  } else if ((style === "circular" || style === "cubed") && !isPoll) {
    const cube = style === "cubed";
    const newContainers = [];
    let converted = false;
    if (embeds.length) {
      embeds.forEach((embed, index) => {
        const made = buildContainerFromEmbed(embed, prefs, index === 0 ? content : "", { cube });
        if (made) {
          newContainers.push(made);
          converted = true;
        }
      });
    }

    if (!embeds.length || converted) {
      if (!converted && content) {
        newContainers.push(buildTextContainer(content, prefs, { cube }));
      }
      const allComponents = [...newContainers, ...containers, ...actionRows];
      const hasV2 = allComponents.some(isContainer);
      if (hasV2) {
        if (converted || newContainers.length) {
          delete next.embeds;
          delete next.content;
        }
        next.components = allComponents;
        flags |= V2;
      } else if (Array.isArray(next.components)) {
        next.components = allComponents;
      }
    } else {
      // embeds could not be converted, keep them as normal embeds
      if (embeds.length) next.embeds = embeds.map((embed) => decorateEmbed(embed, prefs));
    }
  } else {
    if (embeds.length) next.embeds = embeds.map((embed) => decorateEmbed(embed, prefs));
    if (Array.isArray(next.components)) {
      const allComponents = [...containers, ...actionRows];
      next.components = allComponents;
      if (allComponents.some(isContainer)) flags |= V2;
    }
  }

  if (privateOn) flags |= MessageFlags.Ephemeral;

  if (flags) next.flags = flags;
  else if (hadFlags) next.flags = 0;
  else delete next.flags;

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
  CALM_GREEN,
  CALM_RED,
  ensureTables,
  normalizeHex,
  getPreferences,
  setPreferences,
  resetPreferences,
  hasMediaConsent,
  embedToText,
  decorateEmbed,
  resolveColor,
  classifyColor,
  applyPayloadPreferences,
  installPreferenceHooks,
};
