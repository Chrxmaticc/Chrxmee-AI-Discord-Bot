// commands/music.js
// Lavalink music player through Shoukaku.
const {
  SlashCommandBuilder,
  EmbedBuilder,
  escapeMarkdown,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
} = require("discord.js");
// A music bot that joins a stage starts in the audience and cannot be heard.
// With Mute Members it can make itself a speaker. Check the channel and the
// server, so a channel role override can still grant the permission.
function canUnsuppress(guild, stage) {
  const me = guild?.members?.me;
  if (me?.permissions?.has?.(PermissionFlagsBits.MuteMembers)) return true;
  const perms = me ? stage?.permissionsFor?.(me) : null;
  return Boolean(perms?.has?.(PermissionFlagsBits.MuteMembers));
}
const musicFilters = require("../utils/musicFilters");

const queues = new Map();        // guildId -> track[]
const history = new Map();       // guildId -> previous tracks
const repeatModes = new Map();   // guildId -> off | track | queue
const volumes = new Map();       // guildId -> 1-100
const markers = new Map();       // guildId -> { start, end, loop }
const endWatchers = new Map();   // guildId -> interval
const trackWatches = new Map();  // guildId -> playback watchdog
const textChannels = new Map();  // guildId -> last text channel used
const hookedPlayers = new WeakSet();
const failureNoted = new Map();  // guildId -> { encoded, at }
const pendingFallbacks = new Map(); // guildId -> Promise<boolean>
const advanceLog = new Map();    // guildId -> { encoded, at }
const lastVoiceClose = new Map(); // guildId -> { code, reason, at }
const voiceNotice = new Map();    // guildId -> { code, at }
const activeFilters = new Map();  // guildId -> filter label
const liveJoins = new Set();      // guildIds with a join being checked
const leaving = new Set();        // guildIds leaving voice on purpose
const nodeInfoCache = new WeakMap(); // node -> { info, caps, at }
const settingsCache = new Map(); // guildId -> music_settings row
const schemaReady = new WeakMap(); // pool -> Promise
let botClient = null;

const COLOR = 0x7c7ce0;
const HISTORY_LIMIT = 50;
const REPEAT_MODES = ["off", "track", "queue"];
const MAX_PLAYLIST_ITEMS = 100;

// custom emojis
const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  warn: "<:lowwarning:1559014951975395351>",
  agree: "<:agreed:1525639597135237131>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  voice: "<:voice:1485005132621152358>",
  queue: "<:inbox:1559008785702457445>",
  shuffle: "<:Adaption_Wheel:1526537780229046342>",
  repeat: "<a:emoji_52:1544845538329895032>",
  loading: "<a:emoji_52:1544845538329895032>",
  skip: "<:Reply_Continued:1531902914824638584>",
  prev: "<:History:1550901727547498579>",
  stop: "<:sad_trashcan:1559006806825504779>",
  filter: "<:Filter:1560402991985729662>",
  settings: "<:Settings:1525601248278216725>",
  on: "<:on:1545571641684135946>",
  off: "<:off:1545571608897265726>",
  pause: "<:off:1545571608897265726>",
  resume: "<:on:1545571641684135946>",
  timer: "<:Timer:1559004828733018203>",
  search: "<:Compass_Discover_Icon:1526542192494248067>",
  dj: "<:Holographic_owner_crown:1527401510487461969>",
  link: "<:Link:1525603398341103806>",
  pencil: "<:Pencil:1530377899251601408>",
};

const CONTROL_SUBS = new Set([
  "skip", "stop", "pause", "resume", "volume", "filter",
  "player-set", "player-end", "player-loop", "player-clear",
  "repeat", "shuffle", "previous", "jump", "remove", "move", "seek", "clear", "leave",
]);

// Search prefix per Lavalink/LavaSrc source (same idea as chrm's PREFIX_OF).
// YouTube is only at the end of the preferred list: a node without YouTube
// never gets a ytsearch: query, and SoundCloud is tried first.
const PREFIX_OF = {
  soundcloud: "scsearch",
  soundy: "scsearch",
  deezer: "dzsearch",
  applemusic: "amsearch",
  spotify: "spsearch",
  yandexmusic: "ymsearch",
  tidal: "tdsearch",
  qobuz: "qbsearch",
  jiosaavn: "jssearch",
  vkmusic: "vksearch",
  bandcamp: "bcsearch",
  youtube: "ytsearch",
};

// SoundCloud's own source is broken upstream: SoundCloud now serves HLS audio
// that Lavalink's built-in source cannot read. Use soundy when the node has it,
// then the other playable sources, and built-in SoundCloud only after those.
const PREFERRED_SOURCES = [
  "soundy", "deezer", "applemusic", "spotify", "yandexmusic", "tidal",
  "qobuz", "jiosaavn", "vkmusic", "bandcamp", "soundcloud", "youtube",
];

const SOURCE_NAMES = {
  soundcloud: "SoundCloud", soundy: "SoundCloud", deezer: "Deezer", applemusic: "Apple Music",
  spotify: "Spotify", yandexmusic: "Yandex Music", tidal: "Tidal", qobuz: "Qobuz",
  jiosaavn: "JioSaavn", vkmusic: "VK Music", bandcamp: "Bandcamp", youtube: "YouTube",
};

// Every search prefix the bot understands, and the node source it needs.
const PREFIX_SOURCE = {
  scsearch: ["soundcloud", "soundy"],
  dzsearch: ["deezer"], dzisrc: ["deezer"], dzrec: ["deezer"], dzprev: ["deezer"],
  spsearch: ["spotify"], sprec: ["spotify"],
  amsearch: ["applemusic"], ymsearch: ["yandexmusic"], tdsearch: ["tidal"],
  qbsearch: ["qobuz"], jssearch: ["jiosaavn"], vksearch: ["vkmusic"], bcsearch: ["bandcamp"],
  ytsearch: ["youtube"], ytmsearch: ["youtube"],
};
const SEARCH_PREFIXES = new Set([
  "scsearch", "dzsearch", "dzisrc", "dzrec", "dzprev", "spsearch", "sprec",
  "amsearch", "ymsearch", "tdsearch", "qbsearch", "jssearch", "vksearch",
  "bcsearch", "ytsearch", "ytmsearch",
]);
const DIRECT_PREFIXES = new Set(["http", "https", "local", "file"]);

const MOBILE_HOSTS = {
  "m.soundcloud.com": "soundcloud.com",
  "m.deezer.com": "deezer.com",
};

const BACKUP_PREFIX = "scsearch";
const RETRY_DELAY_MS = 800;
const NODE_INFO_TTL_MS = 5 * 60 * 1000;
const ADVANCE_GUARD_MS = 2500;
const FAILURE_ADVANCE_DELAY_MS = 3000;
const FAILURE_NOTE_TTL_MS = 15000;
const JOIN_CHECK_MS = 1600;
const TRACK_WATCH_MS = 2500;
const TRACK_STALL_MS = 15000;
const TRACK_END_GRACE_MS = 10000;

// soundy ends its errors with soundy={"code":...}; each code becomes plain words.
const SOUNDY_ERRORS = {
  SOUNDCLOUD_DRM: "soundcloud sends this track encrypted, so no music server can play it. try another upload of the same song, or another service.",
  SOUNDCLOUD_PREVIEW: "soundcloud has only a 30-second preview of this track. try another upload of the same song.",
  SOUNDCLOUD_BLOCKED: "soundcloud blocks this track in the server's country. try another song, or another server.",
  SOUNDCLOUD_NOT_STREAMABLE: "the uploader marked this track as not streamable. try another upload of the same song.",
  SOUNDCLOUD_NO_STREAM: "soundcloud has no playable audio for this track. try another upload of the same song.",
};

// Discord voice close codes that a person can act on.
const VOICE_CLOSED = {
  4001: "discord did not understand the voice request. try again.",
  4004: "discord rejected the voice login. try again.",
  4006: "discord ended the voice session. run /music join again.",
  4009: "the voice session timed out. run /music join again.",
  4011: "discord could not find the voice server. try again.",
  4014: "discord disconnected the bot from the voice channel.",
  4015: "discord's voice server crashed. try again.",
  4016: "discord did not accept the voice encryption. the music server needs Lavalink 4.2.0 or newer.",
  4017: "discord requires end-to-end encryption (DAVE) in voice. the music server needs Lavalink 4.2.0 or newer.",
  4020: "discord said the voice request was malformed. try again.",
  4021: "discord is limiting voice joins for this bot. wait a minute, then try again.",
  4022: "the voice call ended. join again.",
};

function voiceClosedText(code, reason) {
  if (VOICE_CLOSED[code]) return VOICE_CLOSED[code];
  const extra = String(reason || "").trim().slice(0, 120);
  if (code) return `discord closed the voice connection (code **${code}**${extra ? `: ${extra}` : ""}).`;
  return "discord closed the voice connection.";
}

function nodeVersion(info) {
  const raw = info?.version;
  if (raw && typeof raw === "object") {
    if (raw.semver) return String(raw.semver);
    const parts = [raw.major, raw.minor, raw.patch].filter((v) => v != null);
    return parts.length ? parts.join(".") : "";
  }
  return String(raw || "").trim();
}

// null means the version is unknown, so do not block the join.
function versionAtLeast(version, wantMajor, wantMinor) {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(version || ""));
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major !== wantMajor) return major > wantMajor;
  return minor >= wantMinor;
}

function joinVoiceError(err) {
  const status = Number(err?.status || 0);
  const raw = String(err?.message || err || "").trim();
  const low = raw.toLowerCase();
  if (low.includes("channelid must be provided") || low.includes("voice state") || low.includes("token, endpoint")) {
    return "the music server is too old for Discord's voice encryption. it needs Lavalink 4.2.0 or newer.";
  }
  if (status === 401 || status === 403) return "the music server rejected the password. check LAVALINK_AUTH.";
  if (low.includes("existing connection")) return "i'm already connected to a voice channel.";
  if (/not established in \d+ seconds/.test(low)) return "discord did not answer the voice join in time. check that i can connect to that channel, then try again.";
  if (raw) return raw.slice(0, 160);
  return "the music server refused the join.";
}

// ── HELPERS ──
function parseTime(str) {
  if (!str) return null;
  const parts = str.split(":").map(Number);
  if (parts.some(isNaN)) return null;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  if (parts.length === 1) return parts[0] * 1000;
  return null;
}

function formatTime(ms) {
  if (!ms) return "0:00";
  const seconds = Math.floor((ms / 1000) % 60);
  const minutes = Math.floor((ms / (1000 * 60)) % 60);
  const hours = Math.floor(ms / (1000 * 60 * 60));
  if (hours > 0) return `${hours}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function safe(text, max = 80) {
  return escapeMarkdown(String(text ?? "")).slice(0, max);
}

function trackLabel(info) {
  const title = safe(info?.title || "unknown", 80);
  const author = safe(info?.author || "", 40);
  return author ? `**${title}** by **${author}**` : `**${title}**`;
}

// ── NODE SOURCES (ask the node, never assume: same idea as chrm) ──
function capsFromInfo(info) {
  if (!info || typeof info !== "object") return null;
  const raw = Array.isArray(info.sourceManagers) ? info.sourceManagers : Array.isArray(info.sources) ? info.sources : null;
  if (!raw) return null;
  const sources = raw.map((s) => String(s || "").toLowerCase()).filter(Boolean);
  const plugins = Array.isArray(info.plugins)
    ? info.plugins.map((p) => String(typeof p === "string" ? p : p?.name || "").toLowerCase()).filter(Boolean)
    : [];
  if (plugins.some((p) => p.startsWith("soundy")) && !sources.includes("soundy")) {
    sources.push("soundy");
  }
  return { sources, plugins, youtube: sources.includes("youtube") };
}

async function getNodeInfo(node) {
  if (!node) return null;
  const cached = nodeInfoCache.get(node);
  if (cached && Date.now() - cached.at < NODE_INFO_TTL_MS) return cached.info;
  let info = null;
  try {
    if (node.rest && typeof node.rest.getLavalinkInfo === "function") info = await node.rest.getLavalinkInfo();
  } catch (err) {
    console.warn("[music] could not read node info:", err?.message || err);
  }
  if (!info) info = node.info || cached?.info || null;
  if (info) nodeInfoCache.set(node, { info, caps: capsFromInfo(info), at: Date.now() });
  return info;
}

async function getNodeCaps(node) {
  if (!node) return null;
  const cached = nodeInfoCache.get(node);
  if (cached && Date.now() - cached.at < NODE_INFO_TTL_MS) return cached.caps;
  const info = await getNodeInfo(node);
  return capsFromInfo(info) || cached?.caps || null;
}

function cachedCaps(node) {
  if (!node) return null;
  const cached = nodeInfoCache.get(node);
  return cached ? cached.caps : capsFromInfo(node.info);
}

function pickSearchSource(caps) {
  if (!caps) return { source: "soundcloud", prefix: "scsearch" };
  for (const name of PREFERRED_SOURCES) {
    if (caps.sources.includes(name)) {
      return { source: name === "soundy" ? "soundcloud" : name, prefix: PREFIX_OF[name] };
    }
  }
  return null;
}

function sourceName(key) {
  return SOURCE_NAMES[key] || key || "that service";
}

function hasPrefix(prefix, caps) {
  if (!caps) return null;
  const keys = PREFIX_SOURCE[prefix] || [];
  return keys.some((key) => caps.sources.includes(key));
}

function unavailableMessage(prefix, caps) {
  const key = (PREFIX_SOURCE[prefix] || [])[0] || prefix;
  const name = sourceName(key);
  const known = [...new Set(caps.sources.filter((s) => PREFIX_OF[s] && s !== "soundy").map((s) => sourceName(s)))];
  const available = known.length ? known.join(", ") : "none the bot knows";
  const best = pickSearchSource(caps);
  let hint = " search by song name, or paste a direct link.";
  if (best && best.prefix !== prefix) {
    hint = ` leave **provider** empty to use ${sourceName(best.source)} instead, or search by song name.`;
  }
  return `${E.error} **${name} is not enabled on this music server.** sources here: ${available}.${hint}`;
}

function normalizeHosts(text) {
  let out = text;
  for (const [mobile, plain] of Object.entries(MOBILE_HOSTS)) {
    out = out.replace(new RegExp(mobile.replace(/\./g, "\\."), "gi"), plain);
  }
  return out;
}

function isLinkQuery(text) {
  return /^https?:\/\//i.test(text) || /^www\./i.test(text);
}

function isYoutubeLink(text) {
  if (!isLinkQuery(text)) return false;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const host = url.hostname.toLowerCase();
    return host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtube-nocookie.com";
  } catch {
    return false;
  }
}

function typedPrefix(text) {
  const idx = text.indexOf(":");
  if (idx <= 0) return "";
  const prefix = text.slice(0, idx).toLowerCase();
  return PREFIX_SOURCE[prefix] || DIRECT_PREFIXES.has(prefix) ? prefix : "";
}

function prepareQuery(rawQuery, provider, caps) {
  const text = normalizeHosts(String(rawQuery || "").trim());
  if (!text) return { error: `${E.error} give me a song name or a link.` };
  const youtubeBlocked = `${E.error} **YouTube is not enabled on this music server.** search by song name (SoundCloud is used by default), or paste a SoundCloud link.`;

  if (isYoutubeLink(text)) {
    if (caps && !caps.youtube) return { error: youtubeBlocked };
    return { identifier: text };
  }

  const prefix = typedPrefix(text);
  if (prefix) {
    if (DIRECT_PREFIXES.has(prefix)) return { identifier: text };
    const ok = hasPrefix(prefix, caps);
    if (ok === false) {
      if (prefix === "ytsearch" || prefix === "ytmsearch") return { error: youtubeBlocked };
      return { error: unavailableMessage(prefix, caps) };
    }
    return { identifier: text };
  }

  if (isLinkQuery(text)) return { identifier: text };

  if (provider) {
    const ok = hasPrefix(provider, caps);
    if (ok === false) {
      if (provider === "ytsearch" || provider === "ytmsearch") return { error: youtubeBlocked };
      return { error: unavailableMessage(provider, caps) };
    }
    return { identifier: `${provider}:${text}` };
  }

  const best = pickSearchSource(caps);
  if (!best) {
    const list = caps.sources.length ? caps.sources.join(", ") : "none";
    return { error: `${E.error} this music server has no search source the bot knows (it reports: ${list}). paste a direct link, or add SoundCloud to the node.` };
  }
  return { identifier: `${best.prefix}:${text}` };
}

function backupText(rawQuery) {
  const text = normalizeHosts(String(rawQuery || "").trim());
  if (!text || isLinkQuery(text)) return "";
  const prefix = typedPrefix(text);
  if (prefix) {
    if (DIRECT_PREFIXES.has(prefix) || prefix === BACKUP_PREFIX) return "";
    return text.slice(text.indexOf(":") + 1).trim();
  }
  return text;
}

// Song words for a fallback search on another source (keeps scsearch: queries too).
function queryWords(rawQuery) {
  const text = normalizeHosts(String(rawQuery || "").trim());
  if (!text || isLinkQuery(text)) return "";
  const prefix = typedPrefix(text);
  if (prefix) {
    if (!SEARCH_PREFIXES.has(prefix)) return "";
    return text.slice(text.indexOf(":") + 1).trim();
  }
  return text;
}

function isSearchIdentifier(identifier) {
  const text = String(identifier || "");
  const idx = text.indexOf(":");
  if (idx <= 0) return false;
  return SEARCH_PREFIXES.has(text.slice(0, idx).toLowerCase());
}

function loadFailed(result) {
  const type = String(result?.loadType || "").toLowerCase();
  return !type || type === "error" || type === "empty";
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveError(err) {
  const status = Number(err?.status || 0);
  const raw = String(err?.message || err || "").trim();
  if (status === 401 || status === 403) return "the music server rejected the password. check LAVALINK_AUTH.";
  if (status) return `the music server answered **${status}** for that search.`;
  if (/abort|timeout/i.test(raw)) return "the music server did not answer the search in time. try again.";
  return `could not reach the music server: ${raw.slice(0, 140)}`;
}

async function resolveWithFallback(node, identifier, originalText, caps) {
  let result;
  let used = identifier;
  for (let attempt = 0; attempt < 2; attempt++) {
    result = await node.rest.resolve(used);
    if (!loadFailed(result)) break;
    if (attempt === 0) await sleep(RETRY_DELAY_MS);
  }

  // A plain search that gives nothing gets one backup try on SoundCloud.
  const soundcloudOK = !caps || caps.sources.includes("soundcloud") || caps.sources.includes("soundy");
  const words = backupText(originalText);
  if (loadFailed(result) && soundcloudOK && words) {
    const backup = `${BACKUP_PREFIX}:${words}`;
    if (backup.toLowerCase() !== used.toLowerCase()) {
      console.log(`[music] ${used} gave nothing, trying ${backup}`);
      try {
        result = await node.rest.resolve(backup);
        used = backup;
      } catch (err) {
        console.warn("[music] backup search failed:", err?.message || err);
      }
    }
  }
  return { result, identifier: used };
}

// ── ERROR TEXT (plain words for Lavalink / soundy errors) ──
function allText(value, depth = 0, parts = []) {
  if (parts.length >= 60 || depth > 4 || value == null) return parts;
  if (typeof value === "string") {
    if (value) parts.push(value);
    return parts;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    parts.push(String(value));
    return parts;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 20)) allText(item, depth + 1, parts);
    return parts;
  }
  if (typeof value === "object") {
    if (value instanceof Error) {
      allText(value.message, depth + 1, parts);
      if (value.cause) allText(value.cause, depth + 1, parts);
    }
    for (const item of Object.values(value)) allText(item, depth + 1, parts);
  }
  return parts;
}

function textOf(block) {
  return allText(block).join("\n");
}

function deepCause(block) {
  if (!block || typeof block !== "object") return "";
  const inner = block.exception && typeof block.exception === "object" ? block.exception : {};
  let deepest = "";
  for (const src of [block, inner]) {
    for (const key of ["cause", "causeStackTrace", "stackTrace"]) {
      const value = src[key];
      if (typeof value !== "string") continue;
      for (const raw of value.split(/\r?\n/)) {
        const line = raw.trim();
        if (/^caused by:/i.test(line)) deepest = line.replace(/^caused by:\s*/i, "").trim();
      }
    }
  }
  return deepest;
}

function plainCause(value) {
  const line = String(value || "").trim().split(/\r?\n/)[0].trim();
  if (!line) return "";
  const idx = line.indexOf(": ");
  if (idx > 0) {
    const head = line.slice(0, idx).trim();
    const tail = line.slice(idx + 2).trim();
    if (tail && /(Exception|Error|Throwable)$/.test(head)) return tail;
  }
  return line;
}

function isGenericMessage(text) {
  const low = String(text || "").toLowerCase().trim();
  return !low || low.includes("something went wrong") || low.includes("something broke") || low === "unknown error" || low === "internal error";
}

function findSoundy(text) {
  const marker = "soundy=";
  const source = String(text || "");
  const start = source.lastIndexOf(marker);
  if (start < 0) return null;
  const rest = source.slice(start + marker.length);
  const line = rest.split(/\r?\n/)[0] || "";
  const begin = line.indexOf("{");
  const end = line.lastIndexOf("}");
  if (begin < 0 || end <= begin) return null;
  let block;
  try {
    block = JSON.parse(line.slice(begin, end + 1));
  } catch {
    return null;
  }
  if (!block || typeof block !== "object") return null;
  const code = String(block.code || "").trim().toUpperCase();
  const why = SOUNDY_ERRORS[code];
  if (!why) return null;
  return { why, title: String(block.title || "").trim(), author: String(block.author || "").trim() };
}

function soundyLabel(found, info) {
  if (found.title) {
    const author = found.author ? ` by **${safe(found.author, 40)}**` : "";
    return `**${safe(found.title, 80)}**${author}`;
  }
  return info ? trackLabel(info) : "that track";
}

function loadError(data, identifier = "", caps = null) {
  const block = data && typeof data === "object" ? data : {};
  try {
    console.error(`[music] load error for ${JSON.stringify(identifier)}: ${JSON.stringify(block).slice(0, 800)}`);
  } catch {}
  if (!block || Object.keys(block).length === 0) {
    return "could not load that track: the music server gave an empty answer. try again.";
  }
  const flat = textOf(block);
  const soundy = findSoundy(flat);
  if (soundy) return `could not load ${soundyLabel(soundy, null)}. ${soundy.why}`;
  // soundy 1.1.1 says "No playable stream" for SoundCloud's encrypted HLS tracks.
  if (/no playable stream found for track|no transcodings found for track|cbc-encrypted-hls|ctr-encrypted-hls/i.test(flat)) {
    return `could not load that track. ${SOUNDY_ERRORS.SOUNDCLOUD_DRM}`;
  }
  const exception = block.exception && typeof block.exception === "object" ? block.exception : {};
  const bits = [block.message, block.cause, exception.message, exception.cause].map((v) => String(v || ""));
  const stack = deepCause(block);
  const text = `${bits.join(" ")} ${stack}`.toLowerCase();
  if (caps && !caps.youtube && text.includes("youtube")) {
    return "could not load that track: **YouTube is not enabled on this music server.** search by song name, or paste a SoundCloud link.";
  }
  for (const [words, line] of [
    [["429", "too many requests", "rate limit"], "the music service is limiting the server. wait a minute, then try again."],
    [["timed out", "timeout"], "the music service answered too slowly. try again."],
    [["did not detect any supported formats", "unsupported format", "unknown format", "no suitable format"], "the music server cannot read this audio format. try another upload, another search result, or another service."],
    [["404", "no tracks", "not found"], "the music service does not have that track."],
    [["401", "403", "invalid client", "unauthorized"], "the music server could not sign in to that service."],
    [["500", "502", "503", "504", "unavailable"], "the music service is down for a moment. try again."],
  ]) {
    if (words.some((word) => text.includes(word))) return `could not load that track: ${line}`;
  }
  const cause = String(block.cause || exception.cause || "").trim();
  const plain = plainCause(stack || cause);
  if (plain && !isGenericMessage(plain)) return `could not load that track: ${plain.slice(0, 140)}`;
  const raw = String(block.message || exception.message || "").trim();
  if (raw && !isGenericMessage(raw)) return `could not load that track: ${raw.slice(0, 140)}`;
  let short;
  try {
    const trimmed = {};
    for (const [key, value] of Object.entries(block)) if (!/stack/i.test(key)) trimmed[key] = value;
    short = JSON.stringify(trimmed);
  } catch {
    short = String(block);
  }
  return `could not load that track: the music server did not say why (${short.slice(0, 140)}).`;
}

function trackError(exception, info, caps = null) {
  const block = exception && typeof exception === "object" ? exception : { message: String(exception || "") };
  console.error(`[music] track exception (${info?.title || "unknown"}): ${JSON.stringify(block).slice(0, 1200)}`);
  const label = info ? trackLabel(info) : "that track";
  const flat = textOf(block);
  const soundy = findSoundy(flat);
  if (soundy) return `could not play ${soundyLabel(soundy, info)}. ${soundy.why}`;
  const bits = [block.message, block.cause, block.causeStackTrace, block.stackTrace].map((v) => String(v || ""));
  const stack = deepCause(block);
  const text = `${bits.join(" ")} ${stack}`.toLowerCase();
  if (caps && !caps.youtube && text.includes("youtube")) {
    return `could not play ${label}: **YouTube is not enabled on this music server.** search by song name, or use a SoundCloud link.`;
  }
  const soundcloudTrack = text.includes("soundcloud") || String(info?.uri || "").toLowerCase().includes("soundcloud.com") || String(info?.sourceName || "").toLowerCase().includes("soundcloud");
  const drmProblem = /no playable stream found for track|no transcodings found for track|cbc-encrypted-hls|ctr-encrypted-hls/.test(text);
  if (drmProblem && soundcloudTrack) {
    return `could not play ${label}. ${SOUNDY_ERRORS.SOUNDCLOUD_DRM}`;
  }
  const formatProblem = text.includes("did not detect any supported formats") || text.includes("invalid status code for soundcloud stream") || text.includes("/stream/hls") || /soundcloud stream:\s*\d{3}/.test(text);
  if (formatProblem && soundcloudTrack) {
    return `could not play ${label}: this music server's SoundCloud source cannot read SoundCloud's current audio format. the node needs the soundy plugin to play SoundCloud. try another provider, or another upload.`;
  }
  for (const [words, line] of [
    [["did not detect any supported formats", "unsupported format", "no suitable format", "unknown format", "invalid audio"], "the music server cannot read this track's audio format. try another upload, another search result, or another service."],
    [["video unavailable", "video is unavailable", "private video", "not available in your country", "age-restricted", "age restricted"], "the music service says this track is not available. try another upload or another search result."],
    [["no playable stream", "no audio stream", "no audio streams", "no playable audio", "no stream available"], "the music service has no playable audio for this track. try another upload or another search result."],
  ]) {
    if (words.some((word) => text.includes(word))) return `could not play ${label}: ${line}`;
  }
  const cause = String(block.cause || "").trim();
  const plain = plainCause(stack || cause || block.message || "");
  if (plain && !isGenericMessage(plain)) return `could not play ${label}: ${plain.slice(0, 140)}`;
  return `could not play ${label}. the music server could not play this track. try another upload, another search result, or another service.`;
}

function playerError(err) {
  const status = Number(err?.status || 0);
  const text = String(err?.message || err || "").trim();
  const low = text.toLowerCase();
  if (low.includes("channelid must be provided")) return "the music server did not get the voice channel id. update Lavalink to 4.2.0 or newer.";
  if (low.includes("connect to voice server")) return "the music server could not open the voice connection to Discord. try again. if it keeps failing, the node is too slow or cannot reach Discord's voice servers.";
  if (status === 401 || status === 403) return "the music server rejected the password. check LAVALINK_AUTH.";
  if (status === 404) return "the music server lost this player. try again.";
  if (text) return `the music server refused that: ${text.slice(0, 140)}`;
  return `the music server answered ${status || "an error"} for that player update.`;
}

// ── PLAYLISTS, VIBE MIXES AND CUSTOM FILTERS ──
// Shared helpers used by /playlist, /vibe and /filters.

function drmText(text) {
  return /soundcloud_drm|drm[- ]?protected|widevine|fairplay|cbc-encrypted-hls|ctr-encrypted-hls|no playable stream found for track|no transcodings found for track|encrypted hls/i.test(
    String(text || "")
  );
}

function drmErrorText(block) {
  const flat = textOf(block);
  const soundy = findSoundy(flat);
  if (soundy && /drm|encrypt/i.test(soundy.why)) return soundy.why;
  if (drmText(flat)) return SOUNDY_ERRORS.SOUNDCLOUD_DRM;
  return "";
}

// Returns "DRM-protected", "not playable" or "" for a Lavalink track.
function trackBlockReason(track) {
  if (!track || typeof track !== "object") return "";
  const info = track.info && typeof track.info === "object" ? track.info : {};
  const flags = [
    info.isDrm, info.isDRM, info.drm, info.hasDrm, info.encrypted, info.isEncrypted,
    info.protected, info.isProtected, track.isDrm, track.drm, track.encrypted,
  ];
  if (flags.some((v) => v === true || v === 1 || String(v).toLowerCase() === "true")) {
    return "DRM-protected";
  }
  const seen = new Set();
  const scan = (value, depth = 0) => {
    if (!value || typeof value !== "object" || depth > 3 || seen.has(value)) return false;
    seen.add(value);
    for (const [key, val] of Object.entries(value)) {
      if (/(drm|encrypted|widevine|fairplay)/i.test(key) && (val === true || val === 1 || String(val).toLowerCase() === "true")) {
        return true;
      }
      if (val && typeof val === "object" && scan(val, depth + 1)) return true;
    }
    return false;
  };
  if (scan(track.pluginInfo) || scan(info)) return "DRM-protected";
  if (info.isPlayable === false || track.isPlayable === false) return "not playable";
  return "";
}

function blockedTitle(blocked, max = 3) {
  const list = (blocked || []).slice(0, max).map((b) => `**${safe(b.title || "unknown", 50)}**`);
  return list.length ? list.join(", ") + (blocked.length > max ? ` and ${blocked.length - max} more` : "") : "";
}

function normalizePlaylistItem(track, kind = "song") {
  const info = track?.info && typeof track.info === "object" ? track.info : {};
  return {
    title: String(info.title || "unknown").slice(0, 200),
    author: String(info.author || "").slice(0, 200),
    uri: String(info.uri || "").slice(0, 2048),
    identifier: String(info.identifier || "").slice(0, 500),
    sourceName: String(info.sourceName || "").slice(0, 40),
    length: Number(info.length) > 0 ? Number(info.length) : 0,
    isStream: Boolean(info.isStream),
    isSeekable: info.isSeekable !== false,
    artworkUrl: String(info.artworkUrl || "").slice(0, 2048),
    encoded: String(track?.encoded || ""),
    kind,
    addedAt: Date.now(),
  };
}

function queueTrackFromItem(item, playlistRef = null) {
  const track = {
    encoded: String(item.encoded || ""),
    info: {
      title: item.title || "unknown",
      author: item.author || "",
      uri: item.uri || null,
      identifier: item.identifier || "",
      sourceName: item.sourceName || "unknown",
      length: Number(item.length) || 0,
      isStream: Boolean(item.isStream),
      isSeekable: item.isSeekable !== false,
      artworkUrl: item.artworkUrl || null,
    },
  };
  const words = `${item.title || ""} ${item.author || ""}`.trim();
  track.__music = { words, tried: ["scsearch"] };
  if (playlistRef) track.__music.playlist = { ...playlistRef };
  return track;
}

async function mapLimit(items, limit, worker) {
  const list = [...items];
  let next = 0;
  const count = Math.max(1, Math.min(limit, list.length));
  const runners = Array.from({ length: count }, async () => {
    while (next < list.length) {
      const index = next++;
      await worker(list[index], index);
    }
  });
  await Promise.all(runners);
}

async function resolveTracksWithNode(node, caps, rawQuery, opts = {}) {
  const { allowPlaylist = false, limit = 1, provider = null } = opts;
  const prepared = prepareQuery(rawQuery, provider, caps);
  if (prepared.error) {
    return { ok: false, error: prepared.error.replace(E.error, "").trim(), drm: false };
  }
  let resolved;
  try {
    resolved = await resolveWithFallback(node, prepared.identifier, rawQuery, caps);
  } catch (err) {
    return { ok: false, error: resolveError(err), drm: false };
  }
  const result = resolved.result;
  const type = String(result?.loadType || "").toLowerCase();
  if (!result || type === "empty") {
    return {
      ok: false,
      drm: false,
      error: `no results found for **${safe(rawQuery, 80)}**. try another spelling, or pick a provider.`,
    };
  }
  if (type === "error") {
    const why = drmErrorText(result.data);
    if (why) {
      return {
        ok: false,
        drm: true,
        error: `DRM-protected tracks cannot be added to playlists. ${why}`,
      };
    }
    return {
      ok: false,
      drm: false,
      error: loadError(result.data, resolved.identifier, caps).replace(E.error, "").trim(),
    };
  }

  const isSearch = isSearchIdentifier(resolved.identifier);
  const isRealPlaylist = type === "playlist" && !isSearch;
  if (isRealPlaylist && !allowPlaylist) {
    return {
      ok: false,
      drm: false,
      error: "that link is an album or playlist. use kind **Album** to add all its songs.",
    };
  }

  let candidates = [];
  let albumName = "";
  if (type === "track") {
    candidates = result.data ? [result.data] : [];
  } else if (type === "search") {
    candidates = Array.isArray(result.data) ? result.data : [];
  } else if (type === "playlist") {
    candidates = Array.isArray(result.data?.tracks) ? result.data.tracks : [];
    albumName = String(result.data?.info?.name || "").trim();
  }

  const blocked = [];
  const playable = [];
  for (const track of candidates) {
    if (!track || !track.encoded) continue;
    const reason = trackBlockReason(track);
    if (reason) {
      blocked.push({ title: track.info?.title || "unknown", reason });
      continue;
    }
    playable.push(track);
  }
  const drmSkipped = blocked.filter((b) => b.reason === "DRM-protected").length;
  const cap = Math.max(1, Math.min(MAX_PLAYLIST_ITEMS, Number(limit) || 1));
  if (!playable.length) {
    if (drmSkipped) {
      const names = blockedTitle(blocked);
      return {
        ok: false,
        drm: true,
        blocked,
        drmSkipped,
        error: `DRM-protected tracks cannot be added to playlists${names ? `: ${names}` : ""}. try another upload or service.`,
      };
    }
    if (blocked.length) {
      const names = blockedTitle(blocked);
      return { ok: false, drm: false, blocked, error: `tracks that are not playable cannot be added to playlists${names ? `: ${names}` : ""}.` };
    }
    return { ok: false, drm: false, error: "could not load that track. the search returned no playable results." };
  }

  const words = queryWords(rawQuery) || (isLinkQuery(String(rawQuery || "")) ? "" : String(rawQuery || "").trim());
  const prefix = isSearch ? String(resolved.identifier).slice(0, String(resolved.identifier).indexOf(":")).toLowerCase() : "";
  if (words) {
    for (const track of playable) {
      if (!track.__music) track.__music = { words, tried: prefix ? [prefix] : [] };
    }
  }

  return {
    ok: true,
    tracks: playable.slice(0, cap),
    totalPlayable: playable.length,
    truncated: playable.length > cap,
    isPlaylist: isRealPlaylist,
    albumName,
    drmSkipped,
    blocked,
  };
}

async function resolveSearchTracks(client, query, opts = {}) {
  const node = getNode(client);
  if (!node) {
    return { ok: false, error: "the music server is not connected yet. try again in a moment." };
  }
  const caps = await getNodeCaps(node);
  return resolveTracksWithNode(node, caps, query, opts);
}

function fetchJson(url, timeoutMs = 8000) {
  const fetchFn = typeof globalThis.fetch === "function" ? globalThis.fetch : require("node-fetch");
  return new Promise((resolvePromise, reject) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    Promise.resolve()
      .then(() => fetchFn(url, { signal: controller.signal, headers: { "user-agent": "ChrxmeeMusic/1.0" } }))
      .then(async (res) => {
        if (!res || !res.ok) throw new Error(`http ${res?.status || "error"}`);
        return res.json();
      })
      .then((data) => {
        clearTimeout(timer);
        resolvePromise(data);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function normAlbumText(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// Album names come from the public iTunes catalog. Only names and track order
// are used; every song is then resolved on this server's Lavalink node.
async function lookupAlbumByName(name) {
  const term = String(name || "").trim();
  if (!term) return null;
  const search = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=album&limit=5`
  );
  const albums = (Array.isArray(search?.results) ? search.results : []).filter(
    (a) => a && a.collectionId && (!a.wrapperType || a.wrapperType === "collection")
  );
  if (!albums.length) return null;
  const wanted = normAlbumText(term);
  const album =
    albums.find((a) => normAlbumText(a.collectionName) === wanted) ||
    albums.find((a) => normAlbumText(a.collectionName).includes(wanted) || wanted.includes(normAlbumText(a.collectionName))) ||
    albums[0];
  const lookup = await fetchJson(
    `https://itunes.apple.com/lookup?id=${encodeURIComponent(album.collectionId)}&entity=song&limit=200`
  );
  const rows = Array.isArray(lookup?.results) ? lookup.results : [];
  const tracks = rows
    .filter((r) => r && r.wrapperType === "track" && (r.kind === undefined || r.kind === "song") && r.trackName)
    .sort((a, b) => (Number(a.discNumber) || 1) - (Number(b.discNumber) || 1) || (Number(a.trackNumber) || 0) - (Number(b.trackNumber) || 0));
  return {
    albumName: String(album.collectionName || term),
    artist: String(album.artistName || tracks[0]?.artistName || ""),
    tracks,
  };
}

async function resolveAlbumByName(client, node, caps, name) {
  let album = null;
  try {
    album = await lookupAlbumByName(name);
  } catch (err) {
    console.warn("[music] album name lookup failed:", err?.message || err);
  }
  if (!album || !album.tracks.length) {
    return {
      ok: false,
      drm: false,
      error: `could not find an album named **${safe(name, 80)}**. include the artist, paste an album link, or add songs one by one.`,
    };
  }

  const songs = album.tracks.slice(0, MAX_PLAYLIST_ITEMS);
  const results = new Array(songs.length).fill(null);
  const blocked = [];
  let firstError = "";
  await mapLimit(songs.map((song, index) => ({ song, index })), 4, async ({ song, index }) => {
    const query = `${song.trackName || ""} ${song.artistName || album.artist || ""}`.trim();
    const res = await resolveTracksWithNode(node, caps, query, { limit: 1, allowPlaylist: false, provider: null });
    if (res.ok && res.tracks[0]) {
      results[index] = res.tracks[0];
      if (Array.isArray(res.blocked)) blocked.push(...res.blocked);
    } else if (res.drm) {
      blocked.push({ title: song.trackName || "unknown", reason: "DRM-protected" });
    } else if (!firstError && res.error) {
      firstError = res.error;
    }
  });

  const tracks = results.filter(Boolean).slice(0, MAX_PLAYLIST_ITEMS);
  const drmSkipped = blocked.filter((b) => b.reason === "DRM-protected").length;
  const missing = songs.length - tracks.length - drmSkipped;
  if (!tracks.length) {
    if (drmSkipped) {
      return {
        ok: false,
        drm: true,
        albumName: album.albumName,
        blocked,
        drmSkipped,
        error: `every song found for **${safe(album.albumName, 80)}** is DRM-protected, so the album cannot go in a playlist.`,
      };
    }
    return {
      ok: false,
      drm: false,
      error: `could not find playable songs for album **${safe(album.albumName, 80)}** on this music server${firstError ? ` (${firstError.slice(0, 100)})` : ""}. try an album link or add songs one by one.`,
    };
  }
  return {
    ok: true,
    albumName: album.albumName,
    artist: album.artist,
    tracks,
    missing,
    drmSkipped,
    blocked,
    truncated: album.tracks.length > MAX_PLAYLIST_ITEMS,
  };
}

// High-level resolver for /playlist add: kind = "song" | "album".
async function resolvePlaylistItems(client, kind, rawQuery) {
  const query = String(rawQuery || "").trim();
  if (!query) return { ok: false, error: "give me a song or album name or link." };
  const node = getNode(client);
  if (!node) return { ok: false, error: "the music server is not connected yet. try again in a moment." };
  const caps = await getNodeCaps(node);

  if (kind !== "album") {
    const res = await resolveTracksWithNode(node, caps, query, { limit: 1, allowPlaylist: false });
    if (!res.ok) return res;
    return {
      ok: true,
      items: [normalizePlaylistItem(res.tracks[0], "song")],
      albumName: "",
      drmSkipped: 0,
      blocked: [],
    };
  }

  if (isLinkQuery(query)) {
    const res = await resolveTracksWithNode(node, caps, query, { limit: MAX_PLAYLIST_ITEMS, allowPlaylist: true });
    if (!res.ok) return res;
    if (!res.isPlaylist) {
      return {
        ok: false,
        drm: false,
        error: "that link is a single song. use kind **Song** for it, or paste an album or playlist link.",
      };
    }
    const tracks = res.tracks.slice(0, MAX_PLAYLIST_ITEMS);
    return {
      ok: true,
      items: tracks.map((t) => normalizePlaylistItem(t, "album")),
      albumName: res.albumName || "",
      drmSkipped: res.drmSkipped || 0,
      blocked: res.blocked || [],
      truncated: Boolean(res.truncated || res.totalPlayable > MAX_PLAYLIST_ITEMS),
    };
  }

  const album = await resolveAlbumByName(client, node, caps, query);
  if (!album.ok) return album;
  return {
    ok: true,
    items: album.tracks.map((t) => normalizePlaylistItem(t, "album")),
    albumName: album.albumName || query,
    drmSkipped: album.drmSkipped || 0,
    blocked: album.blocked || [],
    missing: album.missing || 0,
    truncated: Boolean(album.truncated),
  };
}

// Adds pre-resolved tracks to the guild queue, joining voice if needed.
async function enqueueTracksForInteraction(interaction, tracks, opts = {}) {
  const client = interaction.client;
  botClient = client;
  const guild = interaction.guild;
  const guildId = guild?.id || interaction.guildId;
  if (!guildId || !guild) return { ok: false, message: `${E.error} music only works in a server.` };
  if (!client.shoukaku) return { ok: false, message: `${E.error} Lavalink is not initialized.` };
  const vc = opts.voiceChannel || interaction.member?.voice?.channel;
  if (!vc) return { ok: false, message: `${E.error} you must be in a voice channel.` };
  const node = getNode(client);
  if (!node) return { ok: false, message: `${E.error} the music server is not connected yet. try again in a moment.` };

  const list = (Array.isArray(tracks) ? tracks : []).filter((t) => t && t.encoded);
  if (!list.length) return { ok: false, message: `${E.error} there are no playable songs to queue.` };

  let player = await reconcilePlayer(client, guild, guildId);
  const queue = queues.get(guildId) || [];
  if (opts.textChannel && typeof opts.textChannel.send === "function") {
    textChannels.set(guildId, opts.textChannel);
  } else if (interaction.channel && typeof interaction.channel.send === "function") {
    textChannels.set(guildId, interaction.channel);
  }

  let stageWarning = null;
  if (!player) {
    const joined = await joinVoice(client, guild, guildId, vc, guild.shardId);
    if (!joined.ok) return { ok: false, message: joined.message };
    player = joined.player;
    stageWarning = joined.warning || null;
  }

  const wasEmpty = queue.length === 0;
  queue.push(...list);
  queues.set(guildId, queue);
  if (wasEmpty) {
    try {
      await playNext(player, guildId);
    } catch (err) {
      console.error("[music] starting queued tracks failed:", err?.message || err);
    }
  }
  refreshStoredPanel(client, guildId).catch(() => {});
  return { ok: true, added: list.length, started: wasEmpty, queueLength: queue.length, warning: stageWarning };
}

function snapshotQueueForPlaylist(guildId) {
  const queue = queues.get(guildId) || [];
  const items = [];
  let skippedDrm = 0;
  for (const track of queue) {
    if (!track || !track.encoded) continue;
    const reason = trackBlockReason(track);
    if (reason) {
      if (reason === "DRM-protected") skippedDrm++;
      continue;
    }
    items.push(normalizePlaylistItem(track, "song"));
    if (items.length >= MAX_PLAYLIST_ITEMS) break;
  }
  return { items, total: queue.length, skippedDrm };
}

async function applyFilterForInteraction(interaction, filter) {
  const client = interaction.client;
  botClient = client;
  const guildId = interaction.guildId;
  if (!guildId || !interaction.guild) return { ok: false, message: `${E.error} filters only work in a server.` };
  if (!client.shoukaku) return { ok: false, message: `${E.error} Lavalink is not initialized.` };
  const settings = await loadSettings(client, guildId);
  if (!canControl(interaction.member, settings)) {
    return { ok: false, message: controlDeniedText(settings) };
  }
  const player = await reconcilePlayer(client, interaction.guild, guildId);
  if (!player) return { ok: false, message: `${E.error} i'm not in a voice channel. play a song first.` };

  try {
    if (filter.reset) {
      await player.clearFilters().catch(() => player.setFilters({}));
      activeFilters.delete(String(guildId));
    } else {
      await player.setFilters(filter.filters);
      activeFilters.set(String(guildId), filter.label || filter.key || "custom");
    }
  } catch (err) {
    return { ok: false, message: `${E.error} could not apply that filter: ${playerError(err)}` };
  }
  refreshStoredPanel(client, guildId).catch(() => {});
  return {
    ok: true,
    label: filter.label || filter.key,
    reset: Boolean(filter.reset),
    description: filter.description || "",
  };
}

function notePlaylistDrm(client, guildId, entry, why) {
  const ref = entry?.__music?.playlist;
  if (!ref || !client) return;
  try {
    const playlistCmd = require("./playlist");
    if (typeof playlistCmd.removeDrmTrackFromPlaylist !== "function") return;
    Promise.resolve(playlistCmd.removeDrmTrackFromPlaylist(client, ref, entry))
      .then((removed) => {
        if (removed) {
          send(
            textChannels.get(String(guildId)),
            `${E.warn} removed **${safe(entry.info?.title || "that track", 60)}** from playlist **${safe(ref.name || "playlist", 50)}** because it is DRM-protected.`
          );
        }
      })
      .catch((err) => console.warn("[music] playlist DRM cleanup failed:", err?.message || err));
  } catch (err) {
    console.warn("[music] playlist DRM cleanup unavailable:", err?.message || err);
  }
}

// ── SETTINGS & DJ MODE ──
function defaultMusicSettings() {
  return {
    dj_enabled: false,
    dj_role_id: null,
    panel_channel_id: null,
    panel_message_id: null,
  };
}

async function ensureMusicSchema(client) {
  const pool = client?.pool;
  if (!pool || typeof pool.query !== "function") return;
  let ready = schemaReady.get(pool);
  if (!ready) {
    ready = pool.query(`
      CREATE TABLE IF NOT EXISTS music_settings (
        guild_id TEXT PRIMARY KEY,
        dj_enabled BOOLEAN DEFAULT FALSE,
        dj_role_id TEXT,
        panel_channel_id TEXT,
        panel_message_id TEXT,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `).catch((err) => {
      console.warn("[music] could not create music_settings table:", err?.message || err);
      schemaReady.delete(pool);
    });
    schemaReady.set(pool, ready);
  }
  await ready;
}

async function loadSettings(client, guildId) {
  const key = String(guildId);
  if (settingsCache.has(key)) return settingsCache.get(key);
  let settings = defaultMusicSettings();
  const pool = client?.pool;
  if (pool && typeof pool.query === "function") {
    try {
      await ensureMusicSchema(client);
      const res = await pool.query(
        `SELECT dj_enabled, dj_role_id, panel_channel_id, panel_message_id FROM music_settings WHERE guild_id = $1`,
        [key]
      );
      const row = res?.rows?.[0];
      if (row) {
        settings = {
          dj_enabled: Boolean(row.dj_enabled),
          dj_role_id: row.dj_role_id ? String(row.dj_role_id) : null,
          panel_channel_id: row.panel_channel_id ? String(row.panel_channel_id) : null,
          panel_message_id: row.panel_message_id ? String(row.panel_message_id) : null,
        };
      }
    } catch (err) {
      console.warn("[music] could not load settings:", err?.message || err);
    }
  }
  settingsCache.set(key, settings);
  return settings;
}

async function saveSettings(client, guildId, settings) {
  const key = String(guildId);
  settingsCache.set(key, settings);
  const pool = client?.pool;
  if (!pool || typeof pool.query !== "function") return;
  try {
    await ensureMusicSchema(client);
    await pool.query(
      `INSERT INTO music_settings (guild_id, dj_enabled, dj_role_id, panel_channel_id, panel_message_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (guild_id) DO UPDATE SET
         dj_enabled = EXCLUDED.dj_enabled,
         dj_role_id = EXCLUDED.dj_role_id,
         panel_channel_id = EXCLUDED.panel_channel_id,
         panel_message_id = EXCLUDED.panel_message_id,
         updated_at = NOW()`,
      [
        key,
        Boolean(settings.dj_enabled),
        settings.dj_role_id || null,
        settings.panel_channel_id || null,
        settings.panel_message_id || null,
      ]
    );
  } catch (err) {
    console.warn("[music] could not save settings:", err?.message || err);
  }
}

function canControl(member, settings) {
  if (!settings?.dj_enabled) return true;
  if (!member) return false;
  if (member.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  const roleId = settings.dj_role_id;
  if (!roleId) return false;
  if (member.roles?.cache?.has?.(roleId)) return true;
  if (Array.isArray(member.roles) && member.roles.includes(roleId)) return true;
  return false;
}

function controlDeniedText(settings) {
  const who = settings?.dj_role_id ? `members with <@&${settings.dj_role_id}>` : "server admins";
  return `${E.error} **DJ mode is on.** only ${who} can control the music.`;
}

// ── QUEUE & PANEL HELPERS ──
function repeatMode(guildId) {
  return repeatModes.get(guildId) || "off";
}

function repeatText(mode = "off") {
  if (mode === "track") return `${E.on} current song`;
  if (mode === "queue") return `${E.on} whole queue`;
  return `${E.off} off`;
}

function pushHistory(guildId, track) {
  if (!track) return;
  const list = history.get(guildId) || [];
  list.push(track);
  if (list.length > HISTORY_LIMIT) list.shift();
  history.set(guildId, list);
}

function shuffleArray(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function trackLink(info) {
  const title = safe(info?.title || "unknown", 80);
  const uri = String(info?.uri || "");
  return /^https?:\/\//i.test(uri) ? `[${title}](${uri})` : `**${title}**`;
}

function noticeEmbed(description, color = COLOR) {
  return new EmbedBuilder().setColor(color).setDescription(description);
}

function errorNotice(description) {
  return noticeEmbed(description, 0xff0000);
}

function buildQueueEmbed(guildId) {
  const queue = queues.get(guildId) || [];
  const mode = repeatMode(guildId);
  const vol = volumes.get(guildId) ?? 100;
  const embed = new EmbedBuilder().setColor(COLOR).setTitle(`${E.queue} Current Queue`);
  if (queue.length === 0) {
    return embed.setDescription(`${E.error} queue is empty.`);
  }
  const list = queue.slice(0, 10).map((t, i) => {
    const label = i === 0 ? `${E.voice} **playing:**` : `**${i + 1}.**`;
    const author = t.info?.author ? ` — **${safe(t.info.author, 40)}**` : "";
    return `${label} ${trackLink(t.info)}${author}`;
  }).join("\n");
  const more = queue.length > 10 ? `\n…and **${queue.length - 10}** more` : "";
  const activeFilter = activeFilters.get(String(guildId));
  return embed
    .setDescription(list + more)
    .addFields(
      { name: "Repeat", value: repeatText(mode), inline: true },
      { name: "Filter", value: activeFilter ? `${E.filter} ${safe(activeFilter, 40)}` : `${E.off} off`, inline: true },
      { name: "Volume", value: `${E.voice} ${vol}%`, inline: true },
      { name: "DJ mode", value: settingsCache.get(guildId)?.dj_enabled ? `${E.dj} on` : `${E.off} off`, inline: true }
    )
    .setFooter({ text: "1 = now playing · use /music jump, remove or move with these numbers" });
}

function emojiForButton(custom) {
  const match = /^<(a?):([A-Za-z0-9_]+):(\d+)>$/.exec(String(custom || ""));
  if (!match) return null;
  return { id: match[3], name: match[2], animated: match[1] === "a" };
}

function withEmoji(button, custom) {
  const emoji = emojiForButton(custom);
  return emoji ? button.setEmoji(emoji) : button;
}

function buildPanelEmbed(client, guildId, heading) {
  const queue = queues.get(guildId) || [];
  const current = queue[0];
  const player = client?.shoukaku?.players?.get(guildId);
  const mode = repeatMode(guildId);
  const vol = volumes.get(guildId) ?? 100;
  const settings = settingsCache.get(guildId) || defaultMusicSettings();
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(heading || `${E.dj} DJ Control Panel`)
    .setFooter({ text: `${E.ai} Chrxmaticc AI · DJ mode: ${settings.dj_enabled ? "on" : "off"}` });
  if (!current?.info) {
    const activeFilter = activeFilters.get(String(guildId));
    return embed
      .setDescription(`${E.voice} nothing is playing right now.\nuse \`/music play\` to add a song.`)
      .addFields(
        { name: "Repeat", value: repeatText(mode), inline: true },
        { name: "Filter", value: activeFilter ? `${E.filter} ${safe(activeFilter, 40)}` : `${E.off} off`, inline: true },
        { name: "Volume", value: `${E.voice} ${vol}%`, inline: true }
      );
  }
  const paused = Boolean(player?.paused);
  const length = current.info.length ? formatTime(current.info.length) : "unknown";
  const upcoming = queue.length - 1;
  const activeFilter = activeFilters.get(String(guildId));
  return embed
    .setDescription(`${E.voice} ${trackLink(current.info)}\nby **${safe(current.info.author || "unknown", 60)}**`)
    .addFields(
      { name: "State", value: paused ? `${E.off} paused` : `${E.on} playing`, inline: true },
      { name: "Length", value: `${E.timer} ${length}`, inline: true },
      { name: "Volume", value: `${E.voice} ${vol}%`, inline: true },
      { name: "Repeat", value: repeatText(mode), inline: true },
      { name: "Filter", value: activeFilter ? `${E.filter} ${safe(activeFilter, 40)}` : `${E.off} off`, inline: true },
      { name: "Up next", value: `${E.queue} ${upcoming} song${upcoming === 1 ? "" : "s"}`, inline: true }
    );
}

function buildPanelRows(client, guildId) {
  const player = client?.shoukaku?.players?.get(guildId);
  const paused = Boolean(player?.paused);
  const mode = repeatMode(guildId);
  const row1 = new ActionRowBuilder().addComponents(
    withEmoji(new ButtonBuilder().setCustomId("music_ctl:toggle").setLabel(paused ? "resume" : "pause").setStyle(paused ? ButtonStyle.Success : ButtonStyle.Primary), paused ? E.resume : E.pause),
    withEmoji(new ButtonBuilder().setCustomId("music_ctl:prev").setLabel("previous").setStyle(ButtonStyle.Secondary), E.prev),
    withEmoji(new ButtonBuilder().setCustomId("music_ctl:skip").setLabel("skip").setStyle(ButtonStyle.Secondary), E.skip),
    withEmoji(new ButtonBuilder().setCustomId("music_ctl:stop").setLabel("stop").setStyle(ButtonStyle.Danger), E.stop),
    withEmoji(new ButtonBuilder().setCustomId("music_ctl:shuffle").setLabel("shuffle").setStyle(ButtonStyle.Secondary), E.shuffle)
  );
  const row2 = new ActionRowBuilder().addComponents(
    withEmoji(new ButtonBuilder().setCustomId("music_ctl:repeat").setLabel(`repeat: ${mode}`).setStyle(mode === "off" ? ButtonStyle.Secondary : ButtonStyle.Success), E.repeat),
    withEmoji(new ButtonBuilder().setCustomId("music_ctl:vol_down").setLabel("vol -").setStyle(ButtonStyle.Secondary), E.voice),
    withEmoji(new ButtonBuilder().setCustomId("music_ctl:vol_up").setLabel("vol +").setStyle(ButtonStyle.Secondary), E.voice),
    withEmoji(new ButtonBuilder().setCustomId("music_ctl:queue").setLabel("queue").setStyle(ButtonStyle.Secondary), E.queue),
    withEmoji(new ButtonBuilder().setCustomId("music_ctl:clear").setLabel("clear queue").setStyle(ButtonStyle.Danger), E.stop)
  );
  return [row1, row2];
}

async function refreshStoredPanel(client, guildId) {
  if (!client) return;
  const settings = settingsCache.get(String(guildId));
  if (!settings?.panel_channel_id || !settings?.panel_message_id) return;
  try {
    const guild = client.guilds?.cache?.get?.(guildId);
    let channel = guild?.channels?.cache?.get?.(settings.panel_channel_id);
    if (!channel && typeof guild?.channels?.fetch === "function") channel = await guild.channels.fetch(settings.panel_channel_id);
    if (!channel?.messages?.fetch) return;
    const message = await channel.messages.fetch(settings.panel_message_id);
    if (message?.edit) {
      await message.edit({
        embeds: [buildPanelEmbed(client, guildId)],
        components: buildPanelRows(client, guildId),
      });
    }
  } catch {
    // The panel may have been deleted. The buttons still work from any copy.
  }
}

async function postOrUpdatePanel(client, guild, channel) {
  const settings = await loadSettings(client, guild.id);
  const sameChannel = settings.panel_channel_id === channel.id;
  let message = null;
  if (sameChannel && settings.panel_message_id) {
    try {
      const old = await channel.messages.fetch(settings.panel_message_id);
      if (old?.edit) {
        const edited = await old.edit({
          embeds: [buildPanelEmbed(client, guild.id)],
          components: buildPanelRows(client, guild.id),
        });
        message = edited || old;
      }
    } catch {}
  }
  const updated = Boolean(message);
  if (!message) {
    message = await channel.send({
      embeds: [buildPanelEmbed(client, guild.id)],
      components: buildPanelRows(client, guild.id),
    });
  }
  settings.panel_channel_id = channel.id;
  settings.panel_message_id = message.id;
  await saveSettings(client, guild.id, settings);
  return { message, updated };
}

async function handleDjCommand(interaction, client) {
  const guild = interaction.guild;
  const member = interaction.member;
  const admin = Boolean(member?.permissions?.has?.(PermissionFlagsBits.Administrator));
  const enabledOpt = interaction.options.getBoolean("enabled");
  const roleOpt = interaction.options.getRole("role");
  const channelOpt = interaction.options.getChannel("channel");
  const hasAdminOptions = typeof enabledOpt === "boolean" || Boolean(roleOpt) || Boolean(channelOpt);
  if (hasAdminOptions && !admin) {
    return interaction.editReply(`${E.error} only admins can change DJ settings or post the panel.`);
  }
  if (channelOpt && channelOpt.type !== ChannelType.GuildText) {
    return interaction.editReply(`${E.error} pick a normal text channel for the DJ panel.`);
  }

  const settings = await loadSettings(client, guild.id);
  let changed = false;

  if (roleOpt) {
    settings.dj_role_id = roleOpt.id;
    changed = true;
  }
  if (typeof enabledOpt === "boolean") {
    if (enabledOpt) {
      if (!settings.dj_role_id) {
        const fallback = guild.roles?.cache?.find?.((r) => String(r.name || "").toLowerCase() === "dj");
        if (!fallback) {
          return interaction.editReply(`${E.error} pick a DJ role first: \`/music dj enabled:true role:@DJ\`.`);
        }
        settings.dj_role_id = fallback.id;
      }
      settings.dj_enabled = true;
    } else {
      settings.dj_enabled = false;
    }
    changed = true;
  }
  if (changed) await saveSettings(client, guild.id, settings);

  let panelLine = "";
  if (channelOpt) {
    try {
      const result = await postOrUpdatePanel(client, guild, channelOpt);
      const url = result.message.url || `https://discord.com/channels/${guild.id}/${channelOpt.id}/${result.message.id}`;
      panelLine = `\n${E.link} [open the DJ panel](${url}) in <#${channelOpt.id}>.`;
    } catch (err) {
      console.error("[music] DJ panel post failed:", err?.message || err);
      return interaction.editReply(`${E.error} could not post the DJ panel there. check my send message permission.`);
    }
  } else if (changed) {
    refreshStoredPanel(client, guild.id).catch(() => {});
  }

  const roleText = settings.dj_role_id ? `<@&${settings.dj_role_id}>` : "not set";
  const can = canControl(member, settings);
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`${E.dj} DJ Mode`)
    .setDescription(
      `${settings.dj_enabled ? E.on : E.off} **DJ mode:** ${settings.dj_enabled ? "on" : "off"}\n` +
      `${E.settings} **DJ role:** ${roleText}\n` +
      `${E.agree} **you can control music:** ${can ? "yes" : "no"}${panelLine}`
    )
    .setFooter({ text: settings.dj_enabled ? "only admins and the DJ role can control playback" : "everyone can control playback" });
  return interaction.editReply({ embeds: [embed] });
}

async function playPrevious(player, guildId) {
  const hist = history.get(guildId) || [];
  if (!hist.length) return { ok: false, message: `${E.error} there is no previous song.` };
  const prev = hist.pop();
  history.set(guildId, hist);
  const queue = queues.get(guildId) || [];
  const current = queue[0] || null;
  const rest = queue.slice(1).filter((t) => t && t !== prev && t.encoded !== prev.encoded);
  queue.splice(0, queue.length, prev);
  if (current) queue.push(current);
  queue.push(...rest);
  queues.set(guildId, queue);
  clearEndWatcher(guildId);
  try {
    await playNext(player, guildId);
  } catch (err) {
    console.error("[music] previous failed:", err?.message || err);
    return { ok: false, message: `${E.error} could not play the previous song: ${playerError(err)}` };
  }
  return { ok: true, message: `${E.prev} playing previous: ${trackLabel(prev.info)}` };
}

async function stopAndLeave(client, guildId, refreshPanel = true) {
  const key = String(guildId);
  leaving.add(key);
  queues.delete(guildId);
  markers.delete(guildId);
  history.delete(guildId);
  repeatModes.delete(guildId);
  volumes.delete(guildId);
  activeFilters.delete(String(guildId));
  advanceLog.delete(guildId);
  failureNoted.delete(guildId);
  pendingFallbacks.delete(guildId);
  clearEndWatcher(guildId);
  clearTrackWatch(guildId);
  await client.shoukaku.leaveVoiceChannel(guildId).catch(() => {});
  if (refreshPanel) refreshStoredPanel(client, guildId).catch(() => {});
  const timer = setTimeout(() => leaving.delete(key), 5000);
  if (typeof timer.unref === "function") timer.unref();
}

function clientOfPlayer(player) {
  return botClient || player?.node?.manager?.connector?.client || null;
}

// Where Discord says the bot is right now (null means not in voice).
function botVoiceChannelId(client, guild) {
  const userId = client?.user?.id;
  return guild?.members?.me?.voice?.channelId
    || guild?.voiceStates?.cache?.get?.(userId)?.channelId
    || null;
}

// Shoukaku keeps a player after Discord drops the bot from voice. Treat that
// player as dead so the bot never says it is in a channel when it is not.
async function reconcilePlayer(client, guild, guildId) {
  const player = client?.shoukaku?.players?.get?.(guildId) || null;
  if (!player) return null;
  let channelId = botVoiceChannelId(client, guild);
  if (!channelId) {
    await sleep(300);
    channelId = botVoiceChannelId(client, guild);
  }
  const connection = client.shoukaku.connections?.get?.(guildId);
  const connected = Boolean(connection && connection.state === 1 && connection.channelId);
  if (!channelId || !connected) {
    console.warn(`[music] clearing a dead voice connection for guild ${guildId}`);
    await stopAndLeave(client, guildId).catch(() => {});
    return null;
  }
  return player;
}

// Join voice and make sure the bot is still in the channel a moment later.
// Discord now refuses old voice clients (DAVE), so a join can look fine and
// then drop within seconds.
// After the bot joins a stage, make it a speaker so the audience can hear it.
// Returns null when the bot is not suppressed anymore (or may be a speaker).
async function makeStageSpeaker(client, guild, vc) {
  if (vc?.type !== ChannelType.GuildStageVoice) return null;
  if (!canUnsuppress(guild, vc)) {
    return `${E.warn} i joined the stage as an audience member. i need the **Mute Members** permission to be a speaker, so music will play once a stage moderator moves me up.`;
  }
  const me = guild?.members?.me;
  let voice = me?.voice;
  if (!voice) {
    await guild?.members?.fetch?.({ user: client.user?.id, force: true }).catch(() => {});
    voice = me?.voice;
  }
  if (!voice?.setSuppressed) {
    return `${E.warn} i could not make myself a speaker in the stage. move me up in the stage to hear the music.`;
  }
  if (voice.suppress === false) return null;
  try {
    await voice.setSuppressed(false);
    return null;
  } catch (err) {
    // The voice state may still show old data. Check it before giving up.
    if (voice.suppress === false) return null;
    console.warn("[music] could not make the bot a stage speaker:", err?.message || err);
    return `${E.warn} i could not make myself a speaker in the stage. move me up in the stage to hear the music.`;
  }
}

async function joinVoice(client, guild, guildId, vc, shardId) {
  const key = String(guildId);
  const node = getNode(client);
  if (!node) return { ok: false, message: `${E.error} the music server is not connected yet. try again in a moment.` };

  const info = await getNodeInfo(node);
  const version = nodeVersion(info);
  const daveOk = versionAtLeast(version, 4, 2);
  if (daveOk === false && vc.type !== ChannelType.GuildStageVoice) {
    return {
      ok: false,
      message: `${E.error} this music server runs **Lavalink ${version}**. Discord now needs **Lavalink 4.2.0 or newer** to join voice. update the node, then try again.`,
    };
  }

  liveJoins.add(key);
  const startedAt = Date.now();
  try {
    let player;
    try {
      player = await client.shoukaku.joinVoiceChannel({
        guildId,
        channelId: vc.id,
        shardId,
        deaf: false,
      });
    } catch (err) {
      console.error("[music] join failed:", err?.status || "", err?.message || err);
      return { ok: false, message: `${E.error} could not join **${safe(vc.name, 60)}**: ${joinVoiceError(err)}` };
    }

    hookPlayer(player, guildId);
    await sleep(JOIN_CHECK_MS);

    const close = lastVoiceClose.get(key);
    const closedAfterJoin = Boolean(close && close.at >= startedAt);
    const inChannel = botVoiceChannelId(client, guild) === vc.id;
    const connection = client.shoukaku.connections?.get?.(guildId);
    const connected = Boolean(connection && connection.state === 1);
    if (closedAfterJoin || !inChannel || !connected) {
      const why = closedAfterJoin
        ? voiceClosedText(close.code, close.reason)
        : "discord did not keep the bot in that voice channel. check that i can connect to it.";
      console.warn("[music] join did not stick:", closedAfterJoin ? close : { inChannel, connected });
      await stopAndLeave(client, guildId).catch(() => {});
      return { ok: false, message: `${E.error} could not stay in **${safe(vc.name, 60)}**. ${why}` };
    }
    const stageWarning = await makeStageSpeaker(client, guild, vc);
    return { ok: true, player, warning: stageWarning };
  } finally {
    liveJoins.delete(key);
  }
}

function noteVoiceProblem(client, guildId, code, reason) {
  const key = String(guildId);
  const now = Date.now();
  const prev = voiceNotice.get(key);
  if (prev && prev.code === code && now - prev.at < 15000) return false;
  voiceNotice.set(key, { code, at: now });
  send(textChannels.get(guildId), `${E.error} voice connection closed: ${voiceClosedText(code, reason)}`);
  return true;
}

// Called when Discord says the bot is no longer in a voice channel.
async function handleVoiceLeave(client, guildId) {
  const key = String(guildId);
  if (leaving.has(key) || liveJoins.has(key)) return;
  const hasVoice = client?.shoukaku?.players?.get?.(guildId) || client?.shoukaku?.connections?.get?.(guildId);
  if (!hasVoice) return;

  const close = lastVoiceClose.get(key);
  const recent = close && Date.now() - close.at < 15000;
  if (recent) {
    noteVoiceProblem(client, guildId, close.code, close.reason);
  } else {
    const prev = voiceNotice.get(key);
    if (!prev || Date.now() - prev.at > 15000) {
      voiceNotice.set(key, { code: 0, at: Date.now() });
      send(textChannels.get(guildId), `${E.error} i was disconnected from the voice channel.`);
    }
  }
  await stopAndLeave(client, guildId).catch(() => {});
}

async function handleButton(interaction) {
  if (!String(interaction.customId || "").startsWith("music_ctl:")) return;
  const client = interaction.client;
  botClient = client;
  const guildId = interaction.guildId;
  const replyError = (message) => interaction.reply({ content: message, ephemeral: true }).catch(() => {});
  if (!guildId || !interaction.guild) return replyError(`${E.error} music controls only work in a server.`);

  let settings;
  try {
    settings = await loadSettings(client, guildId);
  } catch {
    settings = defaultMusicSettings();
  }
  const action = String(interaction.customId).slice("music_ctl:".length);
  if (action !== "queue" && !canControl(interaction.member, settings)) {
    return replyError(controlDeniedText(settings));
  }
  if (!client.shoukaku) return replyError(`${E.error} Lavalink is not initialized.`);
  if (interaction.channel && typeof interaction.channel.send === "function") {
    textChannels.set(guildId, interaction.channel);
  }
  const player = await reconcilePlayer(client, interaction.guild, guildId);
  const queue = queues.get(guildId) || [];

  const refreshPanel = async () => {
    const payload = { embeds: [buildPanelEmbed(client, guildId)], components: buildPanelRows(client, guildId) };
    let updated = false;
    if (interaction.message) {
      updated = await interaction.update(payload).then(() => true).catch(() => false);
    }
    if (!updated) {
      await interaction.reply({ ...payload, ephemeral: true }).catch(() => {});
    }
    const panelId = settingsCache.get(String(guildId))?.panel_message_id;
    if (!interaction.message || String(interaction.message.id) !== String(panelId)) {
      refreshStoredPanel(client, guildId).catch(() => {});
    }
  };

  try {
    if (action === "queue") {
      if (!queue.length) return replyError(`${E.error} queue is empty.`);
      return interaction.reply({ embeds: [buildQueueEmbed(guildId)], ephemeral: true }).catch(() => {});
    }
    if (!player) return replyError(`${E.error} i'm not in a voice channel.`);

    if (action === "toggle") {
      if (!queue[0]) return replyError(`${E.error} nothing is playing.`);
      await player.setPaused(!player.paused);
      return await refreshPanel();
    }
    if (action === "skip") {
      if (queue.length === 0) return replyError(`${E.error} queue is empty.`);
      await advanceQueue(player, guildId, null, { natural: false, failed: false, guard: false, stopWhenEmpty: true, refresh: false });
      return await refreshPanel();
    }
    if (action === "prev") {
      const result = await playPrevious(player, guildId);
      if (!result.ok) return replyError(result.message);
      return await refreshPanel();
    }
    if (action === "stop") {
      await stopAndLeave(client, guildId, false);
      return await refreshPanel();
    }
    if (action === "shuffle") {
      if (queue.length < 3) return replyError(`${E.shuffle} need at least 2 waiting songs to shuffle.`);
      const upcoming = queue.slice(1);
      shuffleArray(upcoming);
      queue.splice(1, upcoming.length, ...upcoming);
      return await refreshPanel();
    }
    if (action === "repeat") {
      const next = REPEAT_MODES[(REPEAT_MODES.indexOf(repeatMode(guildId)) + 1) % REPEAT_MODES.length];
      repeatModes.set(guildId, next);
      return await refreshPanel();
    }
    if (action === "vol_down" || action === "vol_up") {
      const current = volumes.get(guildId) ?? 100;
      const next = Math.min(100, Math.max(1, current + (action === "vol_up" ? 10 : -10)));
      volumes.set(guildId, next);
      await player.setGlobalVolume(next * 10);
      return await refreshPanel();
    }
    if (action === "clear") {
      if (queue.length <= 1) return replyError(`${E.error} nothing is waiting in the queue.`);
      queue.splice(1);
      return await refreshPanel();
    }
    return replyError(`${E.error} unknown button.`);
  } catch (err) {
    console.error("[music] control button failed:", err?.message || err);
    if (!interaction.replied && !interaction.deferred) {
      return replyError(`${E.error} something went wrong: ${playerError(err)}`);
    }
  }
}

// ── OTHER SOURCES (when a search result cannot be played here) ──
function firstTrackFromResult(result, identifier) {
  const type = String(result?.loadType || "").toLowerCase();
  if (type === "track") return result.data && result.data.encoded ? result.data : null;
  if (type === "search" || (type === "playlist" && isSearchIdentifier(identifier))) {
    const list = type === "search"
      ? (Array.isArray(result.data) ? result.data : [])
      : (Array.isArray(result.data?.tracks) ? result.data.tracks : []);
    return list.find((t) => t && t.encoded) || null;
  }
  return null;
}

function isRetryableTrackError(exception) {
  const block = exception && typeof exception === "object" ? exception : { message: String(exception || "") };
  const flat = textOf(block);
  if (findSoundy(flat)) return true;
  const text = flat.toLowerCase();
  return [
    "no playable stream found for track",
    "no transcodings found for track",
    "cbc-encrypted-hls",
    "ctr-encrypted-hls",
    "did not detect any supported formats",
    "invalid status code for soundcloud stream",
    "no playable stream",
    "unsupported format",
    "no suitable format",
  ].some((word) => text.includes(word));
}

function fallbackCandidates(caps, tried) {
  if (!caps) return [];
  const seen = new Set((tried || []).map((p) => String(p).toLowerCase()));
  const out = [];
  for (const name of PREFERRED_SOURCES) {
    if (!caps.sources.includes(name)) continue;
    const prefix = PREFIX_OF[name];
    if (!prefix || seen.has(prefix)) continue;
    seen.add(prefix);
    out.push({ source: name === "soundy" ? "soundcloud" : name, prefix });
  }
  return out;
}

async function tryFallbackSources(player, guildId, entry, words, tried, candidates) {
  for (const candidate of candidates) {
    try {
      const identifier = `${candidate.prefix}:${words}`;
      const result = await player.node.rest.resolve(identifier);
      const next = firstTrackFromResult(result, identifier);
      if (!next) continue;
      const queue = queues.get(guildId);
      if (!queue || queue[0] !== entry) return false;
      next.__music = { ...(entry.__music || {}), words, tried: [...tried, candidate.prefix] };
      queue[0] = next;
      if (entry.__music?.playlist) {
        // Keep the saved playlist on the playable copy, never on the broken one.
        try {
          const playlistCmd = require("./playlist");
          if (typeof playlistCmd.replacePlaylistItem === "function") {
            const replacement = normalizePlaylistItem(next, "song");
            playlistCmd.replacePlaylistItem(clientOfPlayer(player) || botClient, entry.__music.playlist, entry, replacement);
          }
        } catch (err) {
          console.warn("[music] playlist fallback update failed:", err?.message || err);
        }
      }
      failureNoted.delete(guildId);
      console.log(`[music] switching to ${candidate.source} for "${words}" after an unplayable track`);
      await playNext(player, guildId);
      return true;
    } catch (err) {
      console.warn(`[music] fallback to ${candidate.source} failed:`, err?.message || err);
    }
  }
  send(textChannels.get(guildId), `${E.error} no playable copy of **${safe(words, 60)}** found on ${candidates.map((c) => sourceName(c.source)).join(", ")}.`);
  return false;
}

function getNode(client) {
  if (!client.shoukaku) return null;
  try {
    return client.shoukaku.options.nodeResolver(client.shoukaku.nodes) || null;
  } catch {
    return null;
  }
}

function send(channel, content) {
  if (channel && typeof channel.send === "function") channel.send(content).catch(() => {});
}

function clearEndWatcher(guildId) {
  if (endWatchers.has(guildId)) {
    clearInterval(endWatchers.get(guildId));
    endWatchers.delete(guildId);
  }
}

// ── PLAYBACK WATCHDOG ──
// Lavalink normally sends TrackEndEvent when a song ends. Some nodes and
// streams stop sending audio without sending that event, so the queue waits
// forever. The watchdog moves on when the song is clearly past its end or its
// position stops moving.
function clearTrackWatch(guildId) {
  const watch = trackWatches.get(guildId);
  if (!watch) return;
  if (watch.timer) clearInterval(watch.timer);
  trackWatches.delete(guildId);
}

function filterSpeed(player) {
  const raw = Number(player?.filters?.timescale?.speed);
  if (!Number.isFinite(raw) || raw <= 0.25 || raw >= 4) return 1;
  return raw;
}

function startTrackWatch(player, guildId, info, encoded) {
  clearTrackWatch(guildId);
  const current = queues.get(guildId)?.[0];
  const trackEncoded = String(encoded || current?.encoded || player?.track || "");
  if (!trackEncoded) return;
  const meta = info || current?.info || {};
  const length = Number(meta.length || 0);
  const now = Date.now();
  const watch = {
    player,
    encoded: trackEncoded,
    length: Number.isFinite(length) && length > 0 ? length : 0,
    isStream: Boolean(meta.isStream),
    startedAt: now,
    lastPos: Number(player?.position || 0),
    lastMoveAt: now,
    downAt: 0,
  };
  watch.timer = setInterval(() => checkTrackWatch(player, guildId, watch), TRACK_WATCH_MS);
  if (typeof watch.timer.unref === "function") watch.timer.unref();
  trackWatches.set(guildId, watch);
}

function ensureTrackWatch(player, guildId, info, encoded) {
  const existing = trackWatches.get(guildId);
  const key = String(encoded || "");
  if (existing && existing.encoded === key) {
    if (!existing.length && info) {
      const length = Number(info.length || 0);
      existing.length = Number.isFinite(length) && length > 0 ? length : 0;
      existing.isStream = Boolean(info.isStream);
    }
    return;
  }
  startTrackWatch(player, guildId, info, encoded);
}

// After a seek, line the timer up with the new position (in track time).
function noteTrackSeek(guildId, positionMs) {
  const watch = trackWatches.get(guildId);
  if (!watch) return;
  const pos = Math.max(0, Number(positionMs) || 0);
  watch.startedAt = Date.now() - pos / filterSpeed(watch.player);
  watch.lastPos = null;
  watch.lastMoveAt = Date.now();
}

function watchdogAdvance(player, guildId, watch, natural) {
  clearTrackWatch(guildId);
  advanceQueue(player, guildId, watch.encoded, { natural, failed: !natural, stopWhenEmpty: true })
    .catch((err) => console.error("[music] watchdog advance failed:", err?.message || err));
}

function checkTrackWatch(player, guildId, watch) {
  if (trackWatches.get(guildId) !== watch) return;
  const current = queues.get(guildId)?.[0];
  if (!current || !player) return clearTrackWatch(guildId);
  const active = String(player.track || "");
  if (active && active !== watch.encoded) return clearTrackWatch(guildId);
  if (current.encoded && String(current.encoded) !== watch.encoded) return clearTrackWatch(guildId);

  const now = Date.now();
  const nodeDown = player.node && typeof player.node.state === "number" && player.node.state !== 1;
  if (player.paused || nodeDown) {
    if (!watch.downAt) watch.downAt = now;
    watch.lastPos = null;
    return;
  }
  if (watch.downAt) {
    watch.startedAt += now - watch.downAt;
    watch.lastMoveAt = now;
    watch.downAt = 0;
  }

  const pos = Number(player.position || 0);
  if (watch.lastPos === null || Math.abs(pos - watch.lastPos) > 250) {
    watch.lastPos = pos;
    watch.lastMoveAt = now;
  }

  const speed = filterSpeed(player);
  const expectedMs = watch.length > 0 && !watch.isStream ? watch.length / speed : 0;
  // Time is up and no TrackEndEvent came: the song is over, even if the
  // node still reports it as playing.
  if (expectedMs && now - watch.startedAt >= expectedMs + TRACK_END_GRACE_MS) {
    console.warn(`[music] track in guild ${guildId} passed its end without a TrackEndEvent; moving on`);
    watchdogAdvance(player, guildId, watch, true);
    return;
  }
  if (now - watch.lastMoveAt < TRACK_STALL_MS) return;
  const nearEnd = Boolean(expectedMs && pos >= Math.min(watch.length, expectedMs) - 5000);
  console.warn(`[music] track in guild ${guildId} stopped moving at ${formatTime(pos)}; ${nearEnd ? "treating it as finished" : "skipping it"}`);
  if (!nearEnd) {
    const info = current.info;
    send(textChannels.get(guildId), `${E.warn} ${info ? trackLabel(info) : "the track"} got stuck. skipping to the next track.`);
  }
  watchdogAdvance(player, guildId, watch, nearEnd);
}

function startEndWatcher(player, guildId) {
  clearEndWatcher(guildId);
  const gm = markers.get(guildId);
  if (!gm || !gm.end) return;

  const interval = setInterval(async () => {
    if (!player || !player.track) return clearEndWatcher(guildId);
    if (player.paused) return;
    if (player.position < gm.end - 1500) return;

    clearEndWatcher(guildId);
    if (gm.loop && gm.start !== null) {
      try {
        await player.seekTo(gm.start);
      } catch (err) {
        console.error("[music] loop seek failed:", err.message || err);
      }
      startEndWatcher(player, guildId);
      return;
    }

    // end marker reached: treat it like the song finished
    await advanceQueue(player, guildId, null, { natural: true, failed: false, guard: false, stopWhenEmpty: true });
  }, 1000);

  endWatchers.set(guildId, interval);
}

async function advanceQueue(player, guildId, encoded, opts = {}) {
  const { natural = false, failed = false, guard = true, stopWhenEmpty = false, refresh = true } = opts;
  const queue = queues.get(guildId);
  if (!queue || queue.length === 0) return false;
  if (guard && encoded) {
    const last = advanceLog.get(guildId);
    // A track can fail with TrackExceptionEvent and TrackEndEvent(loadFailed).
    // Both describe the same track, so only move past it once.
    if (last && last.encoded === encoded && Date.now() - last.at < ADVANCE_GUARD_MS) return false;
    advanceLog.set(guildId, { encoded, at: Date.now() });
  }
  clearEndWatcher(guildId);
  clearTrackWatch(guildId);
  const mode = repeatMode(guildId);
  const current = queue[0];

  if (natural && !failed && mode === "track" && current) {
    failureNoted.delete(guildId);
    try {
      await playNext(player, guildId);
    } catch (err) {
      console.error("[music] repeat failed:", err?.message || err);
      return false;
    }
    return true;
  }

  queue.shift();
  if (current && !failed) pushHistory(guildId, current);
  if (natural && !failed && mode === "queue" && current) queue.push(current);

  if (queue.length === 0) {
    if (stopWhenEmpty) await player.stopTrack().catch(() => {});
    if (refresh) refreshStoredPanel(botClient, guildId).catch(() => {});
    return false;
  }

  try {
    await playNext(player, guildId);
    return true;
  } catch (err) {
    console.error("[music] next track failed:", err?.message || err);
    return false;
  }
}

function scheduleFallbackAdvance(player, guildId, entry, encoded) {
  const timer = setTimeout(() => {
    const queue = queues.get(guildId);
    if (!queue || queue.length === 0) return;
    const current = queue[0];
    if (entry ? current !== entry : (encoded && current.encoded !== encoded)) return;
    advanceQueue(player, guildId, encoded, { natural: false, failed: true, stopWhenEmpty: true });
  }, FAILURE_ADVANCE_DELAY_MS);
  if (typeof timer.unref === "function") timer.unref();
}

function hookPlayer(player, guildId) {
  if (hookedPlayers.has(player)) return;
  hookedPlayers.add(player);

  player.on("start", (data) => {
    const queue = queues.get(guildId);
    const current = queue?.[0];
    if (!current) return;
    const eventEncoded = String(data?.track?.encoded || "");
    if (eventEncoded && current.encoded && eventEncoded !== current.encoded) return;
    const info = data?.track?.info || current.info;
    failureNoted.delete(guildId);
    ensureTrackWatch(player, guildId, info, eventEncoded || current.encoded);
    const title = info?.title || "unknown";
    const uri = info?.uri || current.info?.uri || "";
    send(textChannels.get(guildId), `${E.voice} now playing: ${uri ? `**[${title}](${uri})**` : `**${title}**`}`);
    refreshStoredPanel(botClient, guildId).catch(() => {});
  });

  player.on("end", (data) => {
    // Shoukaku v4 sends lowercase reasons: finished, loadFailed, stopped, replaced, cleanup
    const reason = String(data?.reason || "").toLowerCase();
    if (reason !== "finished" && reason !== "loadfailed") return;
    const queue = queues.get(guildId);
    if (!queue || queue.length === 0) return;
    const current = queue[0];
    const encoded = String(data?.track?.encoded || current.encoded || "");
    if (encoded && current.encoded && encoded !== current.encoded) {
      // An end event for a track that already left the front: do not skip the new one.
      return;
    }
    if (reason === "loadfailed" && pendingFallbacks.has(guildId)) {
      // A switch to another source is still in flight: wait for it before moving on.
      const pending = pendingFallbacks.get(guildId);
      pendingFallbacks.delete(guildId);
      pending
        .then((handled) => {
          if (handled) return;
          const q = queues.get(guildId);
          if (!q || q[0] !== current) return;
          failureNoted.delete(guildId);
          advanceQueue(player, guildId, encoded, { natural: false, failed: true });
        })
        .catch((err) => {
          console.error("[music] fallback failed:", err?.message || err);
          const q = queues.get(guildId);
          if (q && q[0] === current) advanceQueue(player, guildId, encoded, { natural: false, failed: true });
        });
      return;
    }
    if (reason === "loadfailed") {
      const noted = failureNoted.get(guildId);
      if (!noted || noted.encoded !== encoded || Date.now() - noted.at > FAILURE_NOTE_TTL_MS) {
        const info = data?.track?.info || current.info;
        send(textChannels.get(guildId), `${E.error} could not play ${info ? trackLabel(info) : "that track"}. the music server could not play it. try another search result or another upload.`);
      }
      failureNoted.delete(guildId);
    } else {
      failureNoted.delete(guildId);
    }
    advanceQueue(player, guildId, encoded, { natural: reason === "finished", failed: reason === "loadfailed", stopWhenEmpty: true });
  });

  player.on("exception", (data) => {
    const queue = queues.get(guildId);
    const entry = queue?.[0];
    if (!entry) return;
    const eventEncoded = String(data?.track?.encoded || "");
    if (eventEncoded && entry.encoded && eventEncoded !== entry.encoded) {
      console.warn("[music] ignoring a track exception for an old track");
      return;
    }
    const encoded = String(entry.encoded || eventEncoded || player.track || "");
    const info = data?.track?.info || entry.info;
    const exception = data?.exception;
    const caps = cachedCaps(player.node);
    const why = trackError(exception, info, caps);
    failureNoted.set(guildId, { encoded, at: Date.now() });

    const drmFailure = drmErrorText(exception);
    const client = clientOfPlayer(player) || botClient;
    const meta = entry.__music;
    const candidates = meta && isRetryableTrackError(exception) ? fallbackCandidates(caps, meta.tried) : [];
    if (candidates.length) {
      send(textChannels.get(guildId), `${E.error} ${why} trying **${sourceName(candidates[0].source)}** instead...`);
      const pending = tryFallbackSources(player, guildId, entry, meta.words, meta.tried || [], candidates).catch((err) => {
        console.error("[music] fallback failed:", err?.message || err);
        return false;
      });
      pendingFallbacks.set(guildId, pending);
      pending.then((handled) => {
        if (pendingFallbacks.get(guildId) === pending) pendingFallbacks.delete(guildId);
        if (!handled) {
          if (drmFailure) notePlaylistDrm(client, guildId, entry, drmFailure);
          const q = queues.get(guildId);
          if (q && q[0] === entry) scheduleFallbackAdvance(player, guildId, entry, encoded);
        }
      });
      return;
    }

    send(textChannels.get(guildId), `${E.error} ${why}`);
    if (drmFailure) notePlaylistDrm(client, guildId, entry, drmFailure);
    // The node normally sends TrackEndEvent(loadFailed) right after this. If it
    // does not, move on so the queue cannot stall.
    scheduleFallbackAdvance(player, guildId, entry, encoded);
  });

  player.on("stuck", (data) => {
    const queue = queues.get(guildId);
    const entry = queue?.[0];
    if (!entry) return;
    const eventEncoded = String(data?.track?.encoded || "");
    if (eventEncoded && entry.encoded && eventEncoded !== entry.encoded) return;
    const encoded = String(entry.encoded || eventEncoded || player.track || "");
    const info = data?.track?.info || entry.info;
    failureNoted.set(guildId, { encoded, at: Date.now() });
    send(textChannels.get(guildId), `${E.warn} ${info ? trackLabel(info) : "the track"} got stuck. skipping to the next track.`);
    scheduleFallbackAdvance(player, guildId, entry, encoded);
  });

  player.on("closed", (data) => {
    const key = String(guildId);
    const code = Number(data?.code || 0);
    const reason = String(data?.reason || "");
    lastVoiceClose.set(key, { code, reason, at: Date.now() });
    console.warn(`[music] voice closed in guild ${guildId}: code=${code} reason=${reason || "none"}`);
    if (leaving.has(key) || liveJoins.has(key)) return;
    const timer = setTimeout(() => {
      if (leaving.has(key) || liveJoins.has(key)) return;
      const client = clientOfPlayer(player);
      if (!client) return;
      const guild = client.guilds?.cache?.get?.(guildId);
      // Discord closes the old socket when the bot moves channel. Shoukaku
      // sends the new voice info to Lavalink, so the bot stays in voice.
      if (code === 4014 && botVoiceChannelId(client, guild)) return;
      noteVoiceProblem(client, guildId, code, reason);
      stopAndLeave(client, guildId).catch(() => {});
    }, 1500);
    if (typeof timer.unref === "function") timer.unref();
  });
}

async function playNext(player, guildId) {
  const queue = queues.get(guildId);
  if (!queue || queue.length === 0) return;

  const track = queue[0];
  const gm = markers.get(guildId);
  const channel = textChannels.get(guildId);

  hookPlayer(player, guildId);
  clearTrackWatch(guildId);

  try {
    await player.playTrack({ track: { encoded: track.encoded } });
    ensureTrackWatch(player, guildId, track.info, track.encoded);

    if (gm && gm.start !== null) {
      try {
        await player.seekTo(gm.start);
        noteTrackSeek(guildId, gm.start);
      } catch {}
    }
    if (gm && gm.end !== null) startEndWatcher(player, guildId);
  } catch (err) {
    console.error("[music] play failed:", err?.message || err);
    send(channel, `${E.error} could not play ${track?.info ? trackLabel(track.info) : "that track"}: ${playerError(err)}`);
    queue.shift();
    if (queue.length > 0) await playNext(player, guildId);
    else refreshStoredPanel(botClient, guildId).catch(() => {});
  }
}

// ── COMMAND ──
module.exports = {
  data: new SlashCommandBuilder()
    .setName("music")
    .setDescription("play music via Lavalink")
    .addSubcommand((s) => s.setName("join").setDescription("make the bot join your voice channel"))
    .addSubcommand((s) =>
      s.setName("play").setDescription("play a song or playlist")
        .addStringOption((o) => o.setName("query").setDescription("song name or URL").setRequired(true))
        .addStringOption((o) => o.setName("provider").setDescription("where to search (default: best source on the server; ignored for links)").setRequired(false)
          .addChoices(
            { name: "SoundCloud", value: "scsearch" },
            { name: "Deezer", value: "dzsearch" },
            { name: "Spotify", value: "spsearch" },
            { name: "Apple Music", value: "amsearch" },
            { name: "YouTube", value: "ytsearch" }
          ))
    )
    .addSubcommand((s) => s.setName("skip").setDescription("skip the current song"))
    .addSubcommand((s) => s.setName("stop").setDescription("stop music and clear the queue"))
    .addSubcommand((s) => s.setName("queue").setDescription("view the current queue"))
    .addSubcommand((s) => s.setName("nowplaying").setDescription("see what's currently playing"))
    .addSubcommand((s) => s.setName("sources").setDescription("show which music sources this server supports"))
    .addSubcommand((s) => s.setName("pause").setDescription("pause the current song"))
    .addSubcommand((s) => s.setName("resume").setDescription("resume the current song"))
    .addSubcommand((s) => s.setName("leave").setDescription("make the bot leave the voice channel"))
    .addSubcommand((s) =>
      s.setName("volume").setDescription("change the volume")
        .addIntegerOption((o) => o.setName("percent").setDescription("1-100").setRequired(true).setMinValue(1).setMaxValue(100))
    )
    .addSubcommand((s) =>
      s.setName("filter").setDescription("apply an audio filter or a saved custom filter")
        .addStringOption((o) => o.setName("type").setDescription("built-in or custom filter (start typing)").setRequired(true).setAutocomplete(true))
    )
    .addSubcommand((s) =>
      s.setName("player-set").setDescription("set the start marker (jump to time)")
        .addStringOption((o) => o.setName("time").setDescription("e.g. 1:30").setRequired(true))
    )
    .addSubcommand((s) =>
      s.setName("player-end").setDescription("set the end marker (stop at time)")
        .addStringOption((o) => o.setName("time").setDescription("e.g. 2:45").setRequired(true))
    )
    .addSubcommand((s) => s.setName("player-loop").setDescription("toggle looping between markers"))
    .addSubcommand((s) => s.setName("player-clear").setDescription("clear all markers"))
    .addSubcommand((s) =>
      s.setName("dj").setDescription("set up DJ mode and post the DJ control panel")
        .addBooleanOption((o) => o.setName("enabled").setDescription("turn DJ-only controls on or off (admin)").setRequired(false))
        .addRoleOption((o) => o.setName("role").setDescription("role that can control music in DJ mode (admin)").setRequired(false))
        .addChannelOption((o) => o.setName("channel").setDescription("text channel for the DJ control panel (admin)").setRequired(false).addChannelTypes(ChannelType.GuildText))
    )
    .addSubcommand((s) =>
      s.setName("repeat").setDescription("set repeat mode")
        .addStringOption((o) => o.setName("mode").setDescription("what to repeat").setRequired(true)
          .addChoices(
            { name: "Off", value: "off" },
            { name: "Current song", value: "track" },
            { name: "Whole queue", value: "queue" }
          ))
    )
    .addSubcommand((s) => s.setName("shuffle").setDescription("shuffle the upcoming songs"))
    .addSubcommand((s) => s.setName("previous").setDescription("play the previous song"))
    .addSubcommand((s) =>
      s.setName("jump").setDescription("jump to a song in the queue")
        .addIntegerOption((o) => o.setName("position").setDescription("queue position (1 = current, 2 = next)").setRequired(true).setMinValue(1))
    )
    .addSubcommand((s) =>
      s.setName("remove").setDescription("remove a waiting song from the queue")
        .addIntegerOption((o) => o.setName("position").setDescription("queue position (2 = next)").setRequired(true).setMinValue(2))
    )
    .addSubcommand((s) =>
      s.setName("move").setDescription("move a waiting song to another queue position")
        .addIntegerOption((o) => o.setName("from").setDescription("current position (2 = next)").setRequired(true).setMinValue(2))
        .addIntegerOption((o) => o.setName("to").setDescription("new position (2 = next)").setRequired(true).setMinValue(2))
    )
    .addSubcommand((s) =>
      s.setName("seek").setDescription("jump to a time in the current song")
        .addStringOption((o) => o.setName("time").setDescription("time like 1:30 or 90").setRequired(true))
    )
    .addSubcommand((s) => s.setName("clear").setDescription("clear all waiting songs (keeps the current song)")),

  async execute(interaction) {
    try {
      await run(interaction);
    } catch (err) {
      console.error("[music] command failed:", err);
      const msg = `${E.error} something went wrong: ${err.message || err}`;
      if (interaction.deferred || interaction.replied) await interaction.editReply(msg).catch(() => {});
      else await interaction.reply({ content: msg, ephemeral: true }).catch(() => {});
    }
  },
  handleButton,
  handleVoiceLeave,

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    if (focused.name !== "type") return interaction.respond([]).catch(() => {});
    const choices = musicFilters.filterChoices(interaction.client, interaction.user.id, focused.value || "");
    return interaction.respond(choices).catch(() => {});
  },

  // Shared music helpers used by /playlist, /vibe and /filters.
  MAX_PLAYLIST_ITEMS,
  resolveSearchTracks,
  resolvePlaylistItems,
  enqueueTracksForInteraction,
  queueTrackFromItem,
  snapshotQueueForPlaylist,
  applyFilterForInteraction,
  trackBlockReason,
  drmErrorText,
};

async function run(interaction) {
  const sub = interaction.options.getSubcommand();
  const guildId = interaction.guildId;
  const member = interaction.member;
  const client = interaction.client;
  const textChannel = interaction.channel;
  botClient = client;

  await interaction.deferReply(sub === "dj" ? { ephemeral: true } : {});
  await loadSettings(client, guildId);

  if (!client.shoukaku) return interaction.editReply(`${E.error} Lavalink is not initialized.`);
  if (sub === "dj") return handleDjCommand(interaction, client);

  const node = getNode(client);
  if (!node) return interaction.editReply(`${E.error} the music server is not connected yet. try again in a moment.`);

  let player = await reconcilePlayer(client, interaction.guild, guildId);
  const queue = queues.get(guildId) || [];
  const gm = markers.get(guildId) || { start: null, end: null, loop: false };
  const settings = settingsCache.get(String(guildId)) || defaultMusicSettings();

  if (textChannel) textChannels.set(guildId, textChannel);

  if (CONTROL_SUBS.has(sub) && !canControl(member, settings)) {
    return interaction.editReply({ embeds: [errorNotice(controlDeniedText(settings))] });
  }

  // ── JOIN ──
  if (sub === "join") {
    const vc = member?.voice?.channel;
    if (!vc) return interaction.editReply(`${E.error} you must be in a voice channel.`);
    if (player) {
      const currentVc = botVoiceChannelId(client, interaction.guild);
      return interaction.editReply(`${E.error} i'm already in ${currentVc ? `<#${currentVc}>` : "a voice channel"}.`);
    }

    const joined = await joinVoice(client, interaction.guild, guildId, vc, interaction.guild.shardId);
    if (!joined.ok) return interaction.editReply(joined.message);
    return interaction.editReply(`${E.voice} joined **${safe(vc.name, 60)}**.${joined.warning ? `\n${joined.warning}` : ""}`);
  }

  // ── SOURCES ──
  if (sub === "sources") {
    const info = await getNodeInfo(node);
    const caps = capsFromInfo(info);
    const embed = new EmbedBuilder().setColor(COLOR).setTitle(`${E.settings} Music Server Sources`);
    if (!info) {
      embed.setDescription("the music server did not report its sources. the bot will try SoundCloud for searches.");
      return interaction.editReply({ embeds: [embed] });
    }
    const version = nodeVersion(info);
    const sources = caps?.sources?.length ? caps.sources.map((s) => `\`${s}\``).join(", ") : "none";
    const plugins = caps?.plugins?.length ? caps.plugins.join(", ") : "none";
    const best = pickSearchSource(caps);
    embed.addFields(
      { name: "Lavalink version", value: (version || "unknown").slice(0, 1024), inline: true },
      { name: "Search used by default", value: best ? `${sourceName(best.source)} (\`${best.prefix}:\`)` : "none the bot knows", inline: true },
      { name: "Sources", value: sources.slice(0, 1024), inline: false },
      { name: "Plugins", value: plugins.slice(0, 1024), inline: false }
    );
    if (versionAtLeast(version, 4, 2) === false) {
      embed.addFields({
        name: "Voice warning",
        value: `${E.warn} Lavalink ${version || "unknown"} is too old for Discord voice. Lavalink 4.2.0 or newer is needed to join voice channels.`,
        inline: false,
      });
    }
    if (caps && !caps.youtube) embed.setFooter({ text: "YouTube is not enabled on this server." });
    return interaction.editReply({ embeds: [embed] });
  }

  // ── PLAY ──
  if (sub === "play") {
    const vc = member?.voice?.channel;
    if (!vc) return interaction.editReply(`${E.error} you must be in a voice channel.`);

    const query = interaction.options.getString("query");
    const provider = interaction.options.getString("provider") || null;
    const caps = await getNodeCaps(node);
    const prepared = prepareQuery(query, provider, caps);
    if (prepared.error) return interaction.editReply(prepared.error);

    await interaction.editReply(`${E.loading} looking for the song...`);

    let resolved;
    try {
      resolved = await resolveWithFallback(node, prepared.identifier, query, caps);
    } catch (err) {
      console.error("[music] resolve failed:", err?.message || err);
      return interaction.editReply(`${E.error} ${resolveError(err)}`);
    }

    const result = resolved.result;
    const type = String(result?.loadType || "").toLowerCase();
    if (!result || type === "empty") {
      return interaction.editReply(`${E.error} no results found for **${safe(query, 80)}**. try another spelling, or pick a provider.`);
    }
    if (type === "error") {
      return interaction.editReply(`${E.error} ${loadError(result.data, resolved.identifier, caps)}`);
    }

    let tracksToAdd = [];
    let playlistName = "";
    if (type === "track") {
      tracksToAdd = result.data ? [result.data] : [];
    } else if (type === "search") {
      const first = (Array.isArray(result.data) ? result.data : []).find((t) => t && t.encoded);
      tracksToAdd = first ? [first] : [];
    } else if (type === "playlist") {
      const all = Array.isArray(result.data?.tracks) ? result.data.tracks : [];
      if (isSearchIdentifier(resolved.identifier)) {
        // soundy answers a search with a playlist; take the top result only
        const first = all.find((t) => t && t.encoded);
        tracksToAdd = first ? [first] : [];
      } else {
        tracksToAdd = all;
        playlistName = result.data?.info?.name || "playlist";
      }
    }

    tracksToAdd = tracksToAdd.filter((t) => t && t.encoded);
    if (!tracksToAdd.length) return interaction.editReply(`${E.error} could not load that track. the search returned no playable results.`);

    // Remember where this track came from, so an unplayable one can be looked
    // up on another source the node has (Deezer, Spotify, ...).
    let musicMeta = null;
    if (tracksToAdd.length === 1) {
      if (isSearchIdentifier(resolved.identifier)) {
        const words = queryWords(query);
        const prefix = resolved.identifier.slice(0, resolved.identifier.indexOf(":")).toLowerCase();
        if (words) musicMeta = { words, tried: [prefix] };
      } else if (type === "track" && /soundcloud\.com/i.test(prepared.identifier)) {
        const info = tracksToAdd[0].info || {};
        const words = `${info.title || ""} ${info.author || ""}`.trim();
        if (words) musicMeta = { words, tried: ["scsearch"] };
      }
    }
    if (musicMeta) tracksToAdd[0].__music = musicMeta;

    let stageWarning = null;
    if (!player) {
      const joined = await joinVoice(client, interaction.guild, guildId, vc, interaction.guild.shardId);
      if (!joined.ok) return interaction.editReply(joined.message);
      player = joined.player;
      stageWarning = joined.warning || null;
    }

    const wasEmpty = queue.length === 0;
    queue.push(...tracksToAdd);
    queues.set(guildId, queue);

    if (wasEmpty) await playNext(player, guildId);

    const added = tracksToAdd.length > 1
      ? `**${tracksToAdd.length}** tracks from **${safe(playlistName, 80)}**`
      : `[${tracksToAdd[0].info.title}](${tracksToAdd[0].info.uri}) by ${tracksToAdd[0].info.author}`;

    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.voice} Added to Queue`)
      .setDescription(added);

    return interaction.editReply({ content: stageWarning || undefined, embeds: [embed] });
  }

  // ── PLAYER MARKERS ──
  if (sub === "player-set") {
    const timeStr = interaction.options.getString("time");
    const ms = parseTime(timeStr);
    if (ms === null) return interaction.editReply(`${E.error} invalid time format (use 1:30).`);
    gm.start = ms;
    markers.set(guildId, gm);
    if (player && player.track) {
      await player.seekTo(ms).catch(() => {});
      noteTrackSeek(guildId, ms);
    }
    return interaction.editReply(`${E.timer} start marker set to **${formatTime(ms)}**.`);
  }

  if (sub === "player-end") {
    const timeStr = interaction.options.getString("time");
    const ms = parseTime(timeStr);
    if (ms === null) return interaction.editReply(`${E.error} invalid time format (use 1:30).`);
    gm.end = ms;
    markers.set(guildId, gm);
    if (player && player.track) startEndWatcher(player, guildId);
    return interaction.editReply(`${E.timer} end marker set to **${formatTime(ms)}**.`);
  }

  if (sub === "player-loop") {
    gm.loop = !gm.loop;
    markers.set(guildId, gm);
    return interaction.editReply(`${E.repeat} marker loop is now **${gm.loop ? "on" : "off"}**.`);
  }

  if (sub === "player-clear") {
    markers.delete(guildId);
    clearEndWatcher(guildId);
    return interaction.editReply(`${E.stop} markers cleared.`);
  }

  if (!player) return interaction.editReply(`${E.error} i'm not in a voice channel.`);

  // ── REPEAT / SHUFFLE / QUEUE CONTROLS ──
  if (sub === "repeat") {
    const mode = interaction.options.getString("mode");
    if (!REPEAT_MODES.includes(mode)) return interaction.editReply({ embeds: [errorNotice(`${E.error} unknown repeat mode.`)] });
    repeatModes.set(guildId, mode);
    refreshStoredPanel(client, guildId).catch(() => {});
    const label = mode === "track" ? "current song" : mode === "queue" ? "whole queue" : "off";
    return interaction.editReply({ embeds: [noticeEmbed(`${E.repeat} repeat is now **${label}**.`)] });
  }

  if (sub === "shuffle") {
    if (queue.length < 3) {
      return interaction.editReply({ embeds: [errorNotice(`${E.shuffle} need at least 2 waiting songs to shuffle.`)] });
    }
    const upcoming = queue.slice(1);
    shuffleArray(upcoming);
    queue.splice(1, upcoming.length, ...upcoming);
    refreshStoredPanel(client, guildId).catch(() => {});
    return interaction.editReply({
      embeds: [new EmbedBuilder().setColor(COLOR).setTitle(`${E.shuffle} Queue Shuffled`)
        .setDescription(`shuffled **${upcoming.length}** waiting songs.`)],
    });
  }

  if (sub === "previous") {
    const result = await playPrevious(player, guildId);
    if (!result.ok) return interaction.editReply({ embeds: [errorNotice(result.message)] });
    refreshStoredPanel(client, guildId).catch(() => {});
    return interaction.editReply({ embeds: [noticeEmbed(result.message)] });
  }

  if (sub === "jump") {
    if (queue.length === 0) return interaction.editReply({ embeds: [errorNotice(`${E.error} queue is empty.`)] });
    const pos = interaction.options.getInteger("position");
    if (pos < 1 || pos > queue.length) {
      return interaction.editReply({ embeds: [errorNotice(`${E.error} the queue only has **${queue.length}** song(s).`)] });
    }
    const target = queue[pos - 1];
    if (pos > 1) {
      const skipped = queue.splice(0, pos - 1);
      for (const track of skipped) pushHistory(guildId, track);
    }
    clearEndWatcher(guildId);
    await playNext(player, guildId);
    refreshStoredPanel(client, guildId).catch(() => {});
    const verb = pos === 1 ? "restarted" : "jumped to";
    return interaction.editReply({
      embeds: [noticeEmbed(`${E.search} ${verb} ${trackLabel(target?.info)}.`)],
    });
  }

  if (sub === "remove") {
    const pos = interaction.options.getInteger("position");
    if (pos < 2) return interaction.editReply({ embeds: [errorNotice(`${E.error} use \`/music skip\` to skip the current song.`)] });
    if (pos > queue.length) {
      return interaction.editReply({ embeds: [errorNotice(`${E.error} the queue only has **${queue.length}** song(s).`)] });
    }
    const [removed] = queue.splice(pos - 1, 1);
    refreshStoredPanel(client, guildId).catch(() => {});
    return interaction.editReply({
      embeds: [new EmbedBuilder().setColor(COLOR).setTitle(`${E.stop} Song Removed`)
        .setDescription(`removed ${trackLabel(removed?.info)} from position **${pos}**.`)],
    });
  }

  if (sub === "move") {
    const from = interaction.options.getInteger("from");
    const to = interaction.options.getInteger("to");
    if (from < 2 || to < 2) {
      return interaction.editReply({ embeds: [errorNotice(`${E.error} only waiting songs can be moved. position 2 is the next song.`)] });
    }
    if (from > queue.length || to > queue.length) {
      return interaction.editReply({ embeds: [errorNotice(`${E.error} the queue only has **${queue.length}** song(s).`)] });
    }
    if (from === to) return interaction.editReply({ embeds: [errorNotice(`${E.error} pick two different positions.`)] });
    const [track] = queue.splice(from - 1, 1);
    queue.splice(to - 1, 0, track);
    refreshStoredPanel(client, guildId).catch(() => {});
    return interaction.editReply({
      embeds: [new EmbedBuilder().setColor(COLOR).setTitle(`${E.pencil} Queue Updated`)
        .setDescription(`moved ${trackLabel(track?.info)} from position **${from}** to **${to}**.`)],
    });
  }

  if (sub === "seek") {
    const ms = parseTime(interaction.options.getString("time"));
    if (ms === null || ms < 0) return interaction.editReply({ embeds: [errorNotice(`${E.error} invalid time format (use 1:30).`)] });
    const current = queue[0];
    const length = Number(current?.info?.length || 0);
    if (length && ms >= length) {
      return interaction.editReply({ embeds: [errorNotice(`${E.error} this song is only **${formatTime(length)}** long.`)] });
    }
    try {
      await player.seekTo(ms);
      noteTrackSeek(guildId, ms);
    } catch (err) {
      return interaction.editReply({ embeds: [errorNotice(`${E.error} could not seek: ${playerError(err)}`)] });
    }
    if (markers.get(guildId)?.end) startEndWatcher(player, guildId);
    refreshStoredPanel(client, guildId).catch(() => {});
    return interaction.editReply({ embeds: [noticeEmbed(`${E.timer} seeked to **${formatTime(ms)}**.`)] });
  }

  if (sub === "clear") {
    if (queue.length <= 1) {
      return interaction.editReply({ embeds: [errorNotice(`${E.error} nothing is waiting in the queue.`)] });
    }
    const removed = queue.length - 1;
    queue.splice(1);
    refreshStoredPanel(client, guildId).catch(() => {});
    return interaction.editReply({
      embeds: [new EmbedBuilder().setColor(COLOR).setTitle(`${E.stop} Queue Cleared`)
        .setDescription(`removed **${removed}** waiting song(s). the current song keeps playing.`)],
    });
  }

  // ── FILTERS ──
  if (sub === "filter") {
    const filterType = interaction.options.getString("type");
    const filter = musicFilters.resolveFilter(client, interaction.user.id, filterType);
    if (!filter) {
      return interaction.editReply({
        embeds: [errorNotice(`${E.error} unknown filter **${safe(filterType, 40)}**. use a built-in filter or one of your custom filters.`)],
      });
    }
    const applied = await applyFilterForInteraction(interaction, filter);
    if (!applied.ok) return interaction.editReply({ embeds: [errorNotice(applied.message)] });
    if (applied.reset) {
      return interaction.editReply({ embeds: [noticeEmbed(`${E.filter} Applied: **All Filters Removed**`)] });
    }
    const desc = applied.description ? `\n-# ${safe(applied.description, 160)}` : "";
    return interaction.editReply({
      embeds: [new EmbedBuilder().setColor(COLOR).setDescription(`${E.filter} Applied: **${safe(applied.label, 60)}**${desc}`)],
    });
  }

  // ── BASIC CONTROLS ──
  if (sub === "skip") {
    if (queue.length === 0) return interaction.editReply({ embeds: [errorNotice(`${E.error} queue is empty.`)] });
    const hadNext = queue.length > 1;
    await advanceQueue(player, guildId, null, { natural: false, failed: false, guard: false, stopWhenEmpty: true, refresh: false });
    refreshStoredPanel(client, guildId).catch(() => {});
    return interaction.editReply({ embeds: [noticeEmbed(`${E.skip} skipped.${hadNext ? "" : " the queue is empty now."}`)] });
  }

  if (sub === "stop") {
    await stopAndLeave(client, guildId);
    return interaction.editReply({ embeds: [noticeEmbed(`${E.stop} stopped and left the voice channel.`)] });
  }

  if (sub === "queue") {
    return interaction.editReply({ embeds: [buildQueueEmbed(guildId)] });
  }

  if (sub === "nowplaying") {
    const current = queue[0] || (player.track ? { info: null } : null);
    if (!current || !current.info) return interaction.editReply({ embeds: [errorNotice(`${E.error} nothing is playing.`)] });
    return interaction.editReply({
      embeds: [buildPanelEmbed(client, guildId, `${E.voice} Now Playing`)],
      components: buildPanelRows(client, guildId),
    });
  }

  if (sub === "pause") {
    await player.setPaused(true);
    refreshStoredPanel(client, guildId).catch(() => {});
    return interaction.editReply(`${E.pause} paused.`);
  }

  if (sub === "resume") {
    await player.setPaused(false);
    refreshStoredPanel(client, guildId).catch(() => {});
    return interaction.editReply(`${E.resume} resumed.`);
  }

  if (sub === "volume") {
    const vol = interaction.options.getInteger("percent");
    volumes.set(guildId, vol);
    await player.setGlobalVolume(vol * 10);
    refreshStoredPanel(client, guildId).catch(() => {});
    return interaction.editReply(`${E.voice} volume set to **${vol}%**.`);
  }

  if (sub === "leave") {
    await stopAndLeave(client, guildId);
    return interaction.editReply(`${E.stop} left the voice channel.`);
  }
}
