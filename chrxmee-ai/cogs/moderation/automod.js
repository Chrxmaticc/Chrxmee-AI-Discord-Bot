/* cogs/moderation/automod.js — message filters + ai moderation */

const { PermissionFlagsBits } = require('discord.js');
const store = require('./store');
const { callAI } = require('../../tools');

const spamBucket = new Map();  // `${guildId}:${userId}` -> [{ content, at }]
const aiCache = new Map();     // `${guildId}:${content}` -> { value, at }
const AI_CACHE_TTL = 10 * 60 * 1000;
const aiRate = new Map();      // guildId -> [timestamps] of recent ai checks
const aiInFlight = new Map();  // guildId -> number of ai checks running now
const AI_RATE_WINDOW_MS = 10 * 1000;
const AI_RATE_MAX = 8;         // max ai checks per guild per window
const AI_INFLIGHT_MAX = 3;     // max ai checks running at once per guild

function aiRateAllowed(guildId) {
  const now = Date.now();
  const arr = (aiRate.get(guildId) || []).filter(t => now - t < AI_RATE_WINDOW_MS);
  if (arr.length >= AI_RATE_MAX) {
    aiRate.set(guildId, arr);
    return false;
  }
  arr.push(now);
  aiRate.set(guildId, arr);
  return true;
}

function checkCaps(content, minLength, percent) {
  if (content.length < minLength) return false;
  const letters = content.replace(/[^a-zA-Z]/g, '');
  if (letters.length < minLength) return false;
  const caps = letters.replace(/[^A-Z]/g, '').length;
  return (caps / letters.length) * 100 >= percent;
}

function checkMentions(message, cap) {
  const total = message.mentions.users.size + message.mentions.roles.size;
  return total >= cap;
}

function checkInvite(content) {
  return /(discord\.(gg|io|me|li)|discordapp\.com\/invite)\/[a-zA-Z0-9]+/i.test(content);
}

function checkLinks(content, whitelist) {
  const urls = content.match(/https?:\/\/[^\s]+/gi) || [];
  if (!urls.length) return null;
  for (const url of urls) {
    try {
      const host = new URL(url).hostname.replace(/^www\./, '');
      if (!whitelist.some(w => host === w || host.endsWith('.' + w))) return url;
    } catch {}
  }
  return null;
}

function checkZalgo(content) {
  // eslint-disable-next-line no-misleading-character-class -- intentionally matches individual combining marks
  const combining = content.match(/[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g);
  return combining && combining.length > 10;
}

function checkEmojiSpam(content) {
  const emojis = content.match(/<a?:[a-zA-Z0-9_]+:\d+>/g) || [];
  return emojis.length > 8;
}

function checkSpam(guildId, userId, content, count, windowSec) {
  const key = `${guildId}:${userId}`;
  const now = Date.now();
  const arr = (spamBucket.get(key) || []).filter(e => now - e.at < windowSec * 1000);
  arr.push({ content, at: now });
  spamBucket.set(key, arr);
  if (arr.length < count) return false;
  /* check for duplicates */
  const last = arr.slice(-count);
  return last.every(e => e.content === content);
}

function checkNewlines(content, max) {
  const breaks = (content.match(/\n/g) || []).length;
  return breaks >= max;
}

function checkRepeat(content, max) {
  if (!max || max < 3) return false;
  const re = new RegExp(`(\\S)\\1{${max - 1},}`);
  return re.test(content);
}

function checkZeroWidth(content) {
  return /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u00ad]/.test(content);
}

function checkPhishing(content) {
  const lower = content.toLowerCase();
  const bait = /(free\s+nitro|nitro\s+giveaway|claims?\s+your\s+(free\s+)?(nitro|gift|reward)|steam\s+gift|gift\s+card|onlyfans\s+leak|airdrop|giveaway\s+winner|cash\s+app\s+flip)/i;
  if (bait.test(lower)) return true;
  const links = content.match(/https?:\/\/[^\s]+/gi) || [];
  if (!links.length) return false;
  const badHost = /(discord-?nitro|discordgift|discord-app|dlscord|steamcommunl?ty|steamcommunnity|steam-gift|nitro-gift|nitrogift|free-nitro|gift-?card|claim-?nitro)/i;
  const shortener = /^(https?:\/\/)?(bit\.ly|tinyurl\.com|t\.co|is\.gd|shorturl\.at|cutt\.ly|rb\.gy|tiny\.cc|rebrand\.ly|linkvertise\.com)\//i;
  for (const raw of links) {
    try {
      const host = new URL(raw).hostname.replace(/^www\./, '').toLowerCase();
      if (badHost.test(host) || shortener.test(raw)) return true;
      if (/\.(ru|xyz|top|click|gift|fit|rest|cfd|sbs|buzz)$/.test(host) && bait.test(lower)) return true;
    } catch {}
  }
  return false;
}

function checkBlockedWords(content, words) {
  if (!Array.isArray(words) || !words.length) return null;
  const lower = content.toLowerCase();
  for (const raw of words) {
    const w = String(raw || '').trim().toLowerCase();
    if (w && lower.includes(w)) return w;
  }
  return null;
}

function checkEveryonePing(message, content) {
  if (!message.mentions?.everyone && !/@everyone|@here/i.test(content)) return false;
  try {
    if (message.member?.permissions?.has(PermissionFlagsBits.MentionEveryone)) return false;
  } catch {}
  return true;
}

function isImmune(message, config) {
  if (!message.guild || !message.member || message.author.bot) return true;
  const ignoreRoles = [...(config.automodIgnoreRoles || []), ...(config.immuneRoles || [])];
  if (ignoreRoles.some(r => message.member.roles?.cache?.has(r))) return true;
  if ((config.immuneUsers || []).includes(message.author.id)) return true;
  if ((config.automodIgnoreChannels || []).includes(message.channel.id)) return true;
  return false;
}

async function process(message) {
  const config = store.getConfig(message.guild.id);
  if (!config.automodEnabled) return null;
  if (isImmune(message, config)) return null;

  const rules = new Set(config.automodRules || []);
  const content = message.content || '';
  const reason = [];

  if (rules.has('mention_cap') && checkMentions(message, config.automodMentionCap)) reason.push('mass mentions');
  if (rules.has('caps') && checkCaps(content, config.automodCapsMinLength, config.automodCapsPercent)) reason.push('excessive caps');
  if (rules.has('spam') && checkSpam(message.guild.id, message.author.id, content, config.automodSpamCount, config.automodSpamWindow)) reason.push('spam');
  if (rules.has('invite') && checkInvite(content)) reason.push('invite link');
  if (rules.has('links')) {
    const bad = checkLinks(content, config.automodWhitelistDomains);
    if (bad) reason.push(`external link \`${bad.slice(0, 60)}\``);
  }
  if (rules.has('zalgo') && checkZalgo(content)) reason.push('zalgo');
  if (rules.has('emoji_spam') && checkEmojiSpam(content)) reason.push('emoji spam');
  if (rules.has('everyone_ping') && checkEveryonePing(message, content)) reason.push('mass ping');
  if (rules.has('newline_spam') && checkNewlines(content, Number(config.automodNewlineMax) || 8)) reason.push('newline flood');
  if (rules.has('repeat_chars') && checkRepeat(content, Number(config.automodRepeatMax) || 12)) reason.push('repeated characters');
  if (rules.has('zero_width') && checkZeroWidth(content)) reason.push('invisible characters');
  if (rules.has('phishing') && checkPhishing(content)) reason.push('phishing / scam');
  if (rules.has('blocked_words')) {
    const hit = checkBlockedWords(content, config.automodBlockedWords);
    if (hit) reason.push(`blocked word \`${hit.slice(0, 40)}\``);
  }

  if (!reason.length) return null;
  return { reasons: reason };
}

/* ── auto ai moderation — classify one message with chromed ── */
async function processAI(message) {
  const config = store.getConfig(message.guild.id);
  if (!config.automodAiEnabled) return null;
  if (isImmune(message, config)) return null;

  const content = String(message.content || '').trim();
  if (content.length < 3) return null;
  if (!message.channel?.name) return null;

  const cacheKey = `${message.guild.id}:${content.slice(0, 500)}`;
  const cached = aiCache.get(cacheKey);
  if (cached && Date.now() - cached.at < AI_CACHE_TTL) return cached.value;

  /* rate guard: raids should not spam ai calls */
  const guildId = message.guild.id;
  const running = aiInFlight.get(guildId) || 0;
  if (running >= AI_INFLIGHT_MAX) return null;
  if (!aiRateAllowed(guildId)) return null;
  aiInFlight.set(guildId, running + 1);

  const sensitivity = ['low', 'medium', 'high'].includes(config.automodAiSensitivity)
    ? config.automodAiSensitivity
    : 'medium';
  const sensText = {
    low: 'only flag clear, direct rule breaks: hard slurs, threats, explicit scams, explicit sexual content, doxxing.',
    medium: 'flag real rule breaks: harassment, hate speech, slurs, threats, explicit nsfw, scams/phishing, doxxing, spam, encouragement of self-harm.',
    high: 'be strict: flag anything hostile, rude, nsfw-ish, spammy, or against the rules.',
  }[sensitivity];
  const extra = config.automodAiPrompt
    ? `\nserver extra rules (always follow these): ${String(config.automodAiPrompt).slice(0, 600)}`
    : '';

  const system =
    `you are chromed's ai automod for a discord server. read one message and decide if it breaks the server rules.\n` +
    `sensitivity: ${sensText}${extra}\n` +
    `ignore harmless jokes, friendly banter, mild swearing unless the server rules say otherwise, and normal disagreements.\n` +
    `reply with ONLY a json object, no markdown, no explanation:\n` +
    `{"violate": true or false, "categories": ["short category"], "severity": "low" or "medium" or "high", "reason": "one short sentence"}`;

  const prompt =
    `channel: #${message.channel.name}\n` +
    `author: ${message.author.username}\n` +
    `message:\n${content.slice(0, 1500)}`;

  let raw;
  try {
    let timer;
    raw = await Promise.race([
      callAI('speedster', [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ], 0.1, 220),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('ai moderation timed out')), 9000);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
  } catch (err) {
    console.warn('[moderation] ai automod failed:', err.message);
    return null;
  } finally {
    const left = (aiInFlight.get(guildId) || 1) - 1;
    if (left <= 0) aiInFlight.delete(guildId);
    else aiInFlight.set(guildId, left);
  }

  const match = String(raw || '').match(/\{[\s\S]*\}/);
  let parsed = null;
  if (match) {
    try { parsed = JSON.parse(match[0]); } catch {}
  }

  let value = null;
  if (parsed && parsed.violate === true) {
    const categories = Array.isArray(parsed.categories)
      ? parsed.categories.filter(Boolean).slice(0, 4).map(c => String(c).slice(0, 40))
      : [];
    const reason = String(parsed.reason || categories.join(', ') || 'rule break').slice(0, 180);
    const severity = ['low', 'medium', 'high'].includes(parsed.severity) ? parsed.severity : 'medium';
    value = { reasons: [reason], categories, severity, ai: true };
  }

  if (aiCache.size > 500) aiCache.clear();
  aiCache.set(cacheKey, { value, at: Date.now() });
  return value;
}

module.exports = { process, processAI, AI_RATE_MAX, AI_RATE_WINDOW_MS, AI_INFLIGHT_MAX };
