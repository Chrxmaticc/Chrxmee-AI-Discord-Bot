// commands/music.js
// Lavalink music player through Shoukaku.
const { SlashCommandBuilder, EmbedBuilder, escapeMarkdown } = require("discord.js");

const queues = new Map();        // guildId -> track[]
const markers = new Map();       // guildId -> { start, end, loop }
const endWatchers = new Map();   // guildId -> interval
const textChannels = new Map();  // guildId -> last text channel used
const hookedPlayers = new WeakSet();
const failureNoted = new Map();  // guildId -> { encoded, at }
const pendingFallbacks = new Map(); // guildId -> Promise<boolean>
const advanceLog = new Map();    // guildId -> { encoded, at }
const lastVoiceClose = new Map(); // guildId -> { code, at }
const nodeInfoCache = new WeakMap(); // node -> { info, caps, at }

const COLOR = 0x7c7ce0;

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
  4006: "discord ended the voice session. run /music play again.",
  4014: "discord moved the bot out of the voice channel. run /music play again.",
  4015: "discord's voice server crashed. try again.",
  4016: "discord did not accept the voice encryption. update Lavalink to 4.2.0 or newer.",
  4017: "discord requires end-to-end encryption (DAVE) in voice. update Lavalink to 4.2.0 or newer.",
  4021: "discord is limiting voice joins for this bot. wait a minute, then try again.",
  4022: "the voice call ended. join again.",
};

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
  return `❌ **${name} is not enabled on this music server.** sources here: ${available}.${hint}`;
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
  if (!text) return { error: "❌ give me a song name or a link." };
  const youtubeBlocked = "❌ **YouTube is not enabled on this music server.** search by song name (SoundCloud is used by default), or paste a SoundCloud link.";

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
    return { error: `❌ this music server has no search source the bot knows (it reports: ${list}). paste a direct link, or add SoundCloud to the node.` };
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
      next.__music = { words, tried: [...tried, candidate.prefix] };
      queue[0] = next;
      failureNoted.delete(guildId);
      console.log(`[music] switching to ${candidate.source} for "${words}" after an unplayable track`);
      await playNext(player, guildId);
      return true;
    } catch (err) {
      console.warn(`[music] fallback to ${candidate.source} failed:`, err?.message || err);
    }
  }
  send(textChannels.get(guildId), `❌ no playable copy of **${safe(words, 60)}** found on ${candidates.map((c) => sourceName(c.source)).join(", ")}.`);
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

    // end marker reached: go to the next track
    const queue = queues.get(guildId);
    if (queue && queue.length > 0) {
      queue.shift();
      if (queue.length > 0) await playNext(player, guildId);
      else await player.stopTrack().catch(() => {});
    } else {
      await player.stopTrack().catch(() => {});
    }
  }, 1000);

  endWatchers.set(guildId, interval);
}

function advanceQueue(player, guildId, encoded) {
  const queue = queues.get(guildId);
  if (!queue || queue.length === 0) return;
  if (encoded) {
    const last = advanceLog.get(guildId);
    // A track can fail with TrackExceptionEvent and TrackEndEvent(loadFailed).
    // Both describe the same track, so only move past it once.
    if (last && last.encoded === encoded && Date.now() - last.at < ADVANCE_GUARD_MS) return;
    advanceLog.set(guildId, { encoded, at: Date.now() });
  }
  clearEndWatcher(guildId);
  queue.shift();
  if (queue.length === 0) return;
  playNext(player, guildId).catch((err) => console.error("[music] next track failed:", err.message || err));
}

function scheduleFallbackAdvance(player, guildId, entry, encoded) {
  const timer = setTimeout(() => {
    const queue = queues.get(guildId);
    if (!queue || queue.length === 0) return;
    const current = queue[0];
    if (entry ? current !== entry : (encoded && current.encoded !== encoded)) return;
    advanceQueue(player, guildId, encoded);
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
    const title = info?.title || "unknown";
    const uri = info?.uri || current.info?.uri || "";
    send(textChannels.get(guildId), `🎵 now playing: ${uri ? `**[${title}](${uri})**` : `**${title}**`}`);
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
          advanceQueue(player, guildId, encoded);
        })
        .catch((err) => {
          console.error("[music] fallback failed:", err?.message || err);
          const q = queues.get(guildId);
          if (q && q[0] === current) advanceQueue(player, guildId, encoded);
        });
      return;
    }
    if (reason === "loadfailed") {
      const noted = failureNoted.get(guildId);
      if (!noted || noted.encoded !== encoded || Date.now() - noted.at > FAILURE_NOTE_TTL_MS) {
        const info = data?.track?.info || current.info;
        send(textChannels.get(guildId), `❌ could not play ${info ? trackLabel(info) : "that track"}. the music server could not play it. try another search result or another upload.`);
      }
      failureNoted.delete(guildId);
    } else {
      failureNoted.delete(guildId);
    }
    advanceQueue(player, guildId, encoded);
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

    const meta = entry.__music;
    const candidates = meta && isRetryableTrackError(exception) ? fallbackCandidates(caps, meta.tried) : [];
    if (candidates.length) {
      send(textChannels.get(guildId), `❌ ${why} trying **${sourceName(candidates[0].source)}** instead...`);
      const pending = tryFallbackSources(player, guildId, entry, meta.words, meta.tried || [], candidates).catch((err) => {
        console.error("[music] fallback failed:", err?.message || err);
        return false;
      });
      pendingFallbacks.set(guildId, pending);
      pending.then((handled) => {
        if (pendingFallbacks.get(guildId) === pending) pendingFallbacks.delete(guildId);
        if (!handled) {
          const q = queues.get(guildId);
          if (q && q[0] === entry) scheduleFallbackAdvance(player, guildId, entry, encoded);
        }
      });
      return;
    }

    send(textChannels.get(guildId), `❌ ${why}`);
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
    send(textChannels.get(guildId), `⚠️ ${info ? trackLabel(info) : "the track"} got stuck. skipping to the next track.`);
    scheduleFallbackAdvance(player, guildId, entry, encoded);
  });

  player.on("closed", (data) => {
    const code = Number(data?.code || 0);
    const why = VOICE_CLOSED[code];
    if (!why) return;
    const prev = lastVoiceClose.get(guildId);
    if (prev && prev.code === code && Date.now() - prev.at < 20000) return;
    lastVoiceClose.set(guildId, { code, at: Date.now() });
    send(textChannels.get(guildId), `❌ voice connection closed: ${why}`);
  });
}

async function playNext(player, guildId) {
  const queue = queues.get(guildId);
  if (!queue || queue.length === 0) return;

  const track = queue[0];
  const gm = markers.get(guildId);
  const channel = textChannels.get(guildId);

  hookPlayer(player, guildId);

  try {
    await player.playTrack({ track: { encoded: track.encoded } });

    if (gm && gm.start !== null) await player.seekTo(gm.start).catch(() => {});
    if (gm && gm.end !== null) startEndWatcher(player, guildId);
  } catch (err) {
    console.error("[music] play failed:", err?.message || err);
    send(channel, `❌ could not play ${track?.info ? trackLabel(track.info) : "that track"}: ${playerError(err)}`);
    queue.shift();
    if (queue.length > 0) await playNext(player, guildId);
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
      s.setName("filter").setDescription("apply an audio filter")
        .addStringOption((o) => o.setName("type").setDescription("the filter to apply").setRequired(true)
          .addChoices(
            { name: "Bassboost", value: "bassboost" },
            { name: "Nightcore", value: "nightcore" },
            { name: "Vaporwave", value: "vaporwave" },
            { name: "8D Audio", value: "8d" },
            { name: "Karaoke", value: "karaoke" },
            { name: "Tremolo", value: "tremolo" },
            { name: "Vibrato", value: "vibrato" },
            { name: "Reset", value: "reset" }
          ))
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
    .addSubcommand((s) => s.setName("player-clear").setDescription("clear all markers")),

  async execute(interaction) {
    try {
      await run(interaction);
    } catch (err) {
      console.error("[music] command failed:", err);
      const msg = `❌ something went wrong: ${err.message || err}`;
      if (interaction.deferred || interaction.replied) await interaction.editReply(msg).catch(() => {});
      else await interaction.reply({ content: msg, ephemeral: true }).catch(() => {});
    }
  },
};

async function run(interaction) {
  const sub = interaction.options.getSubcommand();
  const guildId = interaction.guildId;
  const member = interaction.member;
  const client = interaction.client;
  const textChannel = interaction.channel;

  await interaction.deferReply();

  if (!client.shoukaku) return interaction.editReply("❌ Lavalink is not initialized.");
  const node = getNode(client);
  if (!node) return interaction.editReply("❌ the music server is not connected yet. try again in a moment.");

  let player = client.shoukaku.players.get(guildId);
  const queue = queues.get(guildId) || [];
  const gm = markers.get(guildId) || { start: null, end: null, loop: false };

  if (textChannel) textChannels.set(guildId, textChannel);

  // ── JOIN ──
  if (sub === "join") {
    const vc = member?.voice?.channel;
    if (!vc) return interaction.editReply("❌ you must be in a voice channel.");
    if (player) return interaction.editReply("❌ i'm already in a voice channel.");

    try {
      player = await client.shoukaku.joinVoiceChannel({
        guildId,
        channelId: vc.id,
        shardId: interaction.guild.shardId,
        deaf: false,
      });
      return interaction.editReply(`🔊 joined **${vc.name}**.`);
    } catch (err) {
      return interaction.editReply(`❌ failed to join: ${err.message}`);
    }
  }

  // ── SOURCES ──
  if (sub === "sources") {
    const info = await getNodeInfo(node);
    const caps = capsFromInfo(info);
    const embed = new EmbedBuilder().setColor(COLOR).setTitle("🎛️ Music Server Sources");
    if (!info) {
      embed.setDescription("the music server did not report its sources. the bot will try SoundCloud for searches.");
      return interaction.editReply({ embeds: [embed] });
    }
    const rawVersion = info.version;
    const version = typeof rawVersion === "object" && rawVersion
      ? rawVersion.semver || [rawVersion.major, rawVersion.minor, rawVersion.patch].filter((v) => v != null).join(".")
      : String(rawVersion || "");
    const sources = caps?.sources?.length ? caps.sources.map((s) => `\`${s}\``).join(", ") : "none";
    const plugins = caps?.plugins?.length ? caps.plugins.join(", ") : "none";
    const best = pickSearchSource(caps);
    embed.addFields(
      { name: "Lavalink version", value: (version || "unknown").slice(0, 1024), inline: true },
      { name: "Search used by default", value: best ? `${sourceName(best.source)} (\`${best.prefix}:\`)` : "none the bot knows", inline: true },
      { name: "Sources", value: sources.slice(0, 1024), inline: false },
      { name: "Plugins", value: plugins.slice(0, 1024), inline: false }
    );
    if (caps && !caps.youtube) embed.setFooter({ text: "YouTube is not enabled on this server." });
    return interaction.editReply({ embeds: [embed] });
  }

  // ── PLAY ──
  if (sub === "play") {
    const vc = member?.voice?.channel;
    if (!vc) return interaction.editReply("❌ you must be in a voice channel.");

    const query = interaction.options.getString("query");
    const provider = interaction.options.getString("provider") || null;
    const caps = await getNodeCaps(node);
    const prepared = prepareQuery(query, provider, caps);
    if (prepared.error) return interaction.editReply(prepared.error);

    await interaction.editReply("⏳ looking for the song...");

    let resolved;
    try {
      resolved = await resolveWithFallback(node, prepared.identifier, query, caps);
    } catch (err) {
      console.error("[music] resolve failed:", err?.message || err);
      return interaction.editReply(`❌ ${resolveError(err)}`);
    }

    const result = resolved.result;
    const type = String(result?.loadType || "").toLowerCase();
    if (!result || type === "empty") {
      return interaction.editReply(`❌ no results found for **${safe(query, 80)}**. try another spelling, or pick a provider.`);
    }
    if (type === "error") {
      return interaction.editReply(`❌ ${loadError(result.data, resolved.identifier, caps)}`);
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
    if (!tracksToAdd.length) return interaction.editReply("❌ could not load that track. the search returned no playable results.");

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

    if (!player) {
      try {
        player = await client.shoukaku.joinVoiceChannel({
          guildId,
          channelId: vc.id,
          shardId: interaction.guild.shardId,
          deaf: false,
        });
      } catch (err) {
        player = client.shoukaku.players.get(guildId);
        if (!player) return interaction.editReply(`❌ failed to join your voice channel: ${err.message}`);
      }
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
      .setTitle("🎵 Added to Queue")
      .setDescription(added);

    return interaction.editReply({ embeds: [embed] });
  }

  // ── PLAYER MARKERS ──
  if (sub === "player-set") {
    const timeStr = interaction.options.getString("time");
    const ms = parseTime(timeStr);
    if (ms === null) return interaction.editReply("❌ invalid time format (use 1:30).");
    gm.start = ms;
    markers.set(guildId, gm);
    if (player && player.track) await player.seekTo(ms).catch(() => {});
    return interaction.editReply(`⏩ start marker set to **${formatTime(ms)}**.`);
  }

  if (sub === "player-end") {
    const timeStr = interaction.options.getString("time");
    const ms = parseTime(timeStr);
    if (ms === null) return interaction.editReply("❌ invalid time format (use 1:30).");
    gm.end = ms;
    markers.set(guildId, gm);
    if (player && player.track) startEndWatcher(player, guildId);
    return interaction.editReply(`⏹️ end marker set to **${formatTime(ms)}**.`);
  }

  if (sub === "player-loop") {
    gm.loop = !gm.loop;
    markers.set(guildId, gm);
    return interaction.editReply(`🔁 marker loop is now **${gm.loop ? "ON" : "OFF"}**.`);
  }

  if (sub === "player-clear") {
    markers.delete(guildId);
    clearEndWatcher(guildId);
    return interaction.editReply("🧹 markers cleared.");
  }

  if (!player) return interaction.editReply("❌ i'm not in a voice channel.");

  // ── FILTERS ──
  if (sub === "filter") {
    const filterType = interaction.options.getString("type");

    if (filterType === "reset") {
      await player.clearFilters().catch(() => player.setFilters({}));
      return interaction.editReply({ embeds: [new EmbedBuilder().setColor(COLOR).setDescription("🎛️ Applied: **All Filters Removed**")] });
    }

    let filters = {};
    let filterName = "";
    if (filterType === "bassboost") {
      filters = { equalizer: [{ band: 0, gain: 0.25 }, { band: 1, gain: 0.2 }, { band: 2, gain: 0.15 }] };
      filterName = "**Bassboost**";
    } else if (filterType === "nightcore") {
      filters = { timescale: { speed: 1.2, pitch: 1.2, rate: 1.0 } };
      filterName = "**Nightcore**";
    } else if (filterType === "vaporwave") {
      filters = { timescale: { speed: 0.8, pitch: 0.8, rate: 1.0 } };
      filterName = "**Vaporwave**";
    } else if (filterType === "8d") {
      filters = { rotation: { rotationHz: 0.2 } };
      filterName = "**8D Audio**";
    } else if (filterType === "karaoke") {
      filters = { karaoke: { level: 1.0, monoLevel: 1.0, filterBand: 220.0, filterWidth: 100.0 } };
      filterName = "**Karaoke**";
    } else if (filterType === "tremolo") {
      filters = { tremolo: { frequency: 4.0, depth: 0.75 } };
      filterName = "**Tremolo**";
    } else if (filterType === "vibrato") {
      filters = { vibrato: { frequency: 4.0, depth: 0.75 } };
      filterName = "**Vibrato**";
    }

    if (!filterName) return interaction.editReply("❌ unknown filter.");
    await player.setFilters(filters);
    return interaction.editReply({ embeds: [new EmbedBuilder().setColor(COLOR).setDescription(`🎛️ Applied: ${filterName}`)] });
  }

  // ── BASIC CONTROLS ──
  if (sub === "skip") {
    if (queue.length === 0) return interaction.editReply("❌ queue is empty.");
    clearEndWatcher(guildId);
    queue.shift();
    if (queue.length === 0) {
      await player.stopTrack().catch(() => {});
      return interaction.editReply("⏭️ skipped. the queue is empty now.");
    }
    await playNext(player, guildId);
    return interaction.editReply("⏭️ skipped.");
  }

  if (sub === "stop") {
    queues.delete(guildId);
    markers.delete(guildId);
    clearEndWatcher(guildId);
    await client.shoukaku.leaveVoiceChannel(guildId).catch(() => {});
    return interaction.editReply("⏹️ stopped and left the voice channel.");
  }

  if (sub === "queue") {
    if (queue.length === 0) return interaction.editReply("📭 queue is empty.");
    const list = queue.slice(0, 10).map((t, i) => `**${i + 1}.** [${t.info.title}](${t.info.uri})`).join("\n");
    const more = queue.length > 10 ? `\n…and **${queue.length - 10}** more` : "";
    return interaction.editReply({ embeds: [new EmbedBuilder().setColor(COLOR).setTitle("🎶 Current Queue").setDescription(list + more)] });
  }

  if (sub === "nowplaying") {
    const current = queue[0] || (player.track ? { info: null } : null);
    if (!current || !current.info) return interaction.editReply("❌ nothing is playing.");
    return interaction.editReply({ embeds: [
      new EmbedBuilder().setColor(COLOR).setTitle("🎧 Now Playing")
        .setDescription(`[${current.info.title}](${current.info.uri})\nby **${current.info.author}**`)
        .addFields({ name: "Length", value: formatTime(current.info.length), inline: true })
    ]});
  }

  if (sub === "pause") {
    await player.setPaused(true);
    return interaction.editReply("⏸️ paused.");
  }

  if (sub === "resume") {
    await player.setPaused(false);
    return interaction.editReply("▶️ resumed.");
  }

  if (sub === "volume") {
    const vol = interaction.options.getInteger("percent");
    await player.setGlobalVolume(vol * 10);
    return interaction.editReply(`🔊 volume set to **${vol}%**.`);
  }

  if (sub === "leave") {
    queues.delete(guildId);
    markers.delete(guildId);
    clearEndWatcher(guildId);
    await client.shoukaku.leaveVoiceChannel(guildId).catch(() => {});
    return interaction.editReply("👋 left the voice channel.");
  }
}
