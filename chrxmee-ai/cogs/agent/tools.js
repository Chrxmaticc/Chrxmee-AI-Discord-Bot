// cogs/agent/tools.js — server tools for the /agent command (channels, roles, members, server).
// Every tool returns a short summary and an undo action so /agent undo can revert it.

const { ChannelType, PermissionFlagsBits } = require("discord.js");

/* ═══════════════════════════════════════════════════════════════
   SMALL HELPERS
   ═══════════════════════════════════════════════════════════════ */

const norm = (s) => String(s ?? "").trim().toLowerCase();

const CHANNEL_TYPES = {
  text: ChannelType.GuildText,
  voice: ChannelType.GuildVoice,
  category: ChannelType.GuildCategory,
  announcement: ChannelType.GuildAnnouncement,
  news: ChannelType.GuildAnnouncement,
  stage: ChannelType.GuildStageVoice,
  forum: ChannelType.GuildForum,
};

const TYPE_LABELS = {
  [ChannelType.GuildText]: "text",
  [ChannelType.GuildVoice]: "voice",
  [ChannelType.GuildCategory]: "category",
  [ChannelType.GuildAnnouncement]: "announcement",
  [ChannelType.GuildStageVoice]: "stage",
  [ChannelType.GuildForum]: "forum",
  [ChannelType.GuildDirectory]: "directory",
  [ChannelType.PublicThread]: "thread",
  [ChannelType.PrivateThread]: "private thread",
};

const NAMED_COLORS = {
  red: "#ff0000", blue: "#3498db", green: "#2ecc71", purple: "#9b59b6",
  pink: "#ff69b4", yellow: "#f1c40f", orange: "#e67e22", black: "#000000",
  white: "#ffffff", gray: "#808080", grey: "#808080", cyan: "#1abc9c",
  teal: "#1abc9c", blurple: "#5865f2", gold: "#ffd700", lime: "#00ff00",
  magenta: "#ff00ff", brown: "#8b4513", navy: "#001f3f", dark: "#2c2f33",
  light: "#eeeeee", rainbow: "#ff69b4",
};

const PERM_ALIASES = {
  admin: "Administrator", all: "Administrator", administrator: "Administrator",
  manage_server: "ManageGuild", manageserver: "ManageGuild", manageguild: "ManageGuild",
  kick: "KickMembers", ban: "BanMembers", timeout: "ModerateMembers",
  nickname: "ManageNicknames", webhooks: "ManageWebhooks", threads: "ManageThreads",
  everyone: "MentionEveryone", view: "ViewChannel", send: "SendMessages",
  attach: "AttachFiles", embed: "EmbedLinks", react: "AddReactions",
  invite: "CreateInstantInvite", history: "ReadMessageHistory",
  external_emojis: "UseExternalEmojis", external_stickers: "UseExternalStickers",
  manage_emojis: "ManageEmojisAndStickers", manage_events: "ManageEvents",
  manage_messages: "ManageMessages", manage_channels: "ManageChannels",
  manage_roles: "ManageRoles", mute: "MuteMembers", deafen: "DeafenMembers",
  move: "MoveMembers", speak: "Speak", connect: "Connect",
};

const PERM_BY_NORM = {};
for (const [name, value] of Object.entries(PermissionFlagsBits)) {
  if (typeof value === "bigint") PERM_BY_NORM[norm(name).replace(/[^a-z0-9]/g, "")] = name;
}
for (const [alias, name] of Object.entries(PERM_ALIASES)) {
  PERM_BY_NORM[norm(alias).replace(/[^a-z0-9]/g, "")] = name;
}

const KEY_PERMS = [
  "Administrator", "ManageGuild", "ManageChannels", "ManageRoles", "ManageMessages",
  "KickMembers", "BanMembers", "ModerateMembers", "MentionEveryone", "ManageWebhooks",
  "ManageThreads", "ManageNicknames", "ViewChannel", "SendMessages", "AttachFiles",
  "EmbedLinks", "AddReactions", "Connect", "Speak", "MuteMembers", "DeafenMembers",
  "MoveMembers", "CreateInstantInvite",
];

function clamp(n, min, max) {
  n = Number(n);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function channelTypeLabel(ch) {
  return TYPE_LABELS[ch.type] || "channel";
}

function channelRef(ch) {
  return ch.type === ChannelType.GuildCategory
    ? `"${ch.name}"`
    : `${channelTypeLabel(ch)} #${ch.name}`;
}

function parseColor(input) {
  if (input === undefined || input === null) return undefined;
  let s = String(input).trim().toLowerCase();
  if (!s || s === "default" || s === "none" || s === "no color") return null;
  if (NAMED_COLORS[s]) s = NAMED_COLORS[s];
  const hex = s.replace(/^#/, "").replace(/^0x/, "");
  if (/^[0-9a-f]{6}$/.test(hex)) return parseInt(hex, 16);
  if (/^[0-9a-f]{3}$/.test(hex)) {
    return parseInt(hex.split("").map(c => c + c).join(""), 16);
  }
  throw new Error(
    `invalid color "${input}" — use a hex code like #ff0000 or a color name like red, blue, green, purple, pink, yellow, orange, black, white`
  );
}

function parseDurationMs(input) {
  if (typeof input === "number" && Number.isFinite(input)) {
    return Math.round(input * 60_000); // plain numbers = minutes
  }
  const str = String(input ?? "").trim().toLowerCase();
  const m = str.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2][0];
  const mult = unit === "s" ? 1000 : unit === "m" ? 60000 : unit === "h" ? 3600000 : unit === "d" ? 86400000 : 604800000;
  return Math.round(n * mult);
}

function resolvePermNames(list) {
  if (list === undefined || list === null) return [];
  const arr = Array.isArray(list) ? list : String(list).split(/[,\s]+/).filter(Boolean);
  const names = [];
  for (const item of arr) {
    const key = norm(item).replace(/[^a-z0-9]/g, "");
    const name = PERM_BY_NORM[key];
    if (!name) {
      throw new Error(
        `unknown permission "${item}" — use names like ManageChannels, ViewChannel, SendMessages, ManageRoles, KickMembers, BanMembers, Administrator`
      );
    }
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

function permsToBits(names) {
  let bits = 0n;
  for (const n of names) bits |= PermissionFlagsBits[n];
  return bits;
}

function bitsToPermNames(bits) {
  const b = BigInt(bits || 0);
  const out = [];
  for (const [name, value] of Object.entries(PermissionFlagsBits)) {
    if (typeof value === "bigint" && value !== 0n && (b & value) === value) out.push(name);
  }
  return out;
}

function keyPerms(bitfield) {
  if (!bitfield) return [];
  return KEY_PERMS.filter(n => bitfield.has(PermissionFlagsBits[n]));
}

function overwriteOptionMap(allowNames, denyNames) {
  const map = {};
  for (const n of allowNames || []) map[n] = true;
  for (const n of denyNames || []) map[n] = false;
  return map;
}

function overwriteSnapshot(o) {
  return {
    id: o.id,
    type: o.type,
    allow: bitsToPermNames(o.allow?.bitfield ?? o.allow ?? 0n),
    deny: bitsToPermNames(o.deny?.bitfield ?? o.deny ?? 0n),
  };
}

/* ═══════════════════════════════════════════════════════════════
   RESOLVERS (name / id / mention → discord object)
   ═══════════════════════════════════════════════════════════════ */

async function resolveGuildChannel(guild, ref) {
  if (ref === undefined || ref === null || String(ref).trim() === "") throw new Error("channel is required");
  let raw = String(ref).trim();
  const mention = raw.match(/^<#(\d+)>$/);
  if (mention) raw = mention[1];
  raw = raw.replace(/^#/, "").trim();

  if (/^\d{15,25}$/.test(raw)) {
    const ch = guild.channels.cache.get(raw) || await guild.channels.fetch(raw).catch(() => null);
    if (ch) return ch;
  }

  const needle = norm(raw);
  const channels = [...guild.channels.cache.values()];
  const exact = channels.filter(c => norm(c.name) === needle);
  const pool = exact.length ? exact : channels.filter(c => norm(c.name).includes(needle));
  if (pool.length === 1) return pool[0];
  if (pool.length > 1) {
    throw new Error(
      `multiple channels match "${ref}": ${pool.slice(0, 6).map(c => `#${c.name} (${c.id})`).join(", ")} — use the id`
    );
  }
  throw new Error(`channel "${ref}" not found`);
}

async function resolveGuildRole(guild, ref) {
  if (ref === undefined || ref === null || String(ref).trim() === "") throw new Error("role is required");
  let raw = String(ref).trim();
  const mention = raw.match(/^<@&(\d+)>$/);
  if (mention) raw = mention[1];
  raw = raw.replace(/^@/, "").trim();

  if (norm(raw) === "everyone") return guild.roles.everyone;

  if (/^\d{15,25}$/.test(raw)) {
    const role = guild.roles.cache.get(raw) || await guild.roles.fetch(raw).catch(() => null);
    if (role) return role;
  }

  const needle = norm(raw);
  const roles = [...guild.roles.cache.values()].filter(r => r.id !== guild.id);
  const exact = roles.filter(r => norm(r.name) === needle);
  const pool = exact.length ? exact : roles.filter(r => norm(r.name).includes(needle));
  if (pool.length === 1) return pool[0];
  if (pool.length > 1) {
    throw new Error(
      `multiple roles match "${ref}": ${pool.slice(0, 6).map(r => `@${r.name} (${r.id})`).join(", ")} — use the id`
    );
  }
  throw new Error(`role "${ref}" not found`);
}

async function resolveMember(guild, ref) {
  if (ref === undefined || ref === null || String(ref).trim() === "") throw new Error("user is required");
  let raw = String(ref).trim();
  const mention = raw.match(/^<@!?(\d+)>$/);
  if (mention) raw = mention[1];

  if (/^\d{15,25}$/.test(raw)) {
    const member = guild.members.cache.get(raw) || await guild.members.fetch(raw).catch(() => null);
    if (member) return member;
  }

  const needle = norm(raw);
  let matches = [...guild.members.cache.values()].filter(m =>
    norm(m.user.username) === needle ||
    norm(m.displayName) === needle ||
    norm(m.user.globalName) === needle
  );

  if (!matches.length) {
    const found = await guild.members.fetch({ query: raw, limit: 10 }).catch(() => null);
    if (found) {
      matches = [...found.values()].filter(m => {
        const hay = [m.user.username, m.displayName, m.user.globalName, m.nickname].filter(Boolean).map(norm);
        return hay.some(h => h === needle || h.includes(needle));
      });
    }
  }

  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(
      `multiple members match "${ref}": ${matches.slice(0, 6).map(m => `${m.user.username} (${m.id})`).join(", ")} — use the id`
    );
  }
  throw new Error(`member "${ref}" not found`);
}

async function resolveUserTarget(guild, ref) {
  if (ref === undefined || ref === null || String(ref).trim() === "") throw new Error("user is required");
  let raw = String(ref).trim();
  const mention = raw.match(/^<@!?(\d+)>$/);
  if (mention) raw = mention[1];

  if (/^\d{15,25}$/.test(raw)) {
    const member = guild.members.cache.get(raw) || await guild.members.fetch(raw).catch(() => null);
    if (member) return { id: member.id, tag: member.user.username, member };
    const user = await guild.client.users.fetch(raw).catch(() => null);
    if (user) return { id: user.id, tag: user.username, member: null };
    throw new Error(`user ${ref} not found`);
  }
  const member = await resolveMember(guild, raw);
  return { id: member.id, tag: member.user.username, member };
}

async function resolveOverwriteTarget(guild, ref) {
  if (ref === undefined || ref === null || String(ref).trim() === "") throw new Error("target role or user is required");
  let raw = String(ref).trim();
  const roleMention = raw.match(/^<@&(\d+)>$/);
  if (roleMention) raw = roleMention[1];
  const userMention = raw.match(/^<@!?(\d+)>$/);
  if (userMention) raw = userMention[1];
  raw = raw.replace(/^@/, "").trim();

  if (norm(raw) === "everyone" || raw === guild.id) {
    return { id: guild.id, type: 0, label: "@everyone", target: guild.roles.everyone };
  }
  if (/^\d{15,25}$/.test(raw)) {
    const role = guild.roles.cache.get(raw);
    if (role) return { id: role.id, type: 0, label: `@${role.name}`, target: role };
    const member = guild.members.cache.get(raw) || await guild.members.fetch(raw).catch(() => null);
    if (member) return { id: member.id, type: 1, label: `@${member.user.username}`, target: member };
    throw new Error(`no role or member found with id ${raw}`);
  }

  const needle = norm(raw);
  const role = [...guild.roles.cache.values()].find(r => r.id !== guild.id && norm(r.name) === needle)
    || [...guild.roles.cache.values()].find(r => r.id !== guild.id && norm(r.name).includes(needle));
  if (role) return { id: role.id, type: 0, label: `@${role.name}`, target: role };

  const member = await resolveMember(guild, raw).catch(() => null);
  if (member) return { id: member.id, type: 1, label: `@${member.user.username}`, target: member };
  throw new Error(`role or member "${ref}" not found`);
}

function meMember(guild) {
  return guild.members.me || guild.members.cache.get(guild.client.user?.id) || null;
}

function assertBotPerm(guild, perm, what) {
  const me = meMember(guild);
  if (!me) throw new Error("i can't find my own member object in this server");
  if (!me.permissions.has(PermissionFlagsBits[perm])) {
    throw new Error(`i don't have the "${perm}" permission in this server${what ? ` to ${what}` : ""}`);
  }
  return me;
}

function assertCanManageRole(guild, role) {
  const me = meMember(guild);
  if (!me) throw new Error("i can't find my own member object in this server");
  if (role.managed) throw new Error(`@${role.name} is managed by an integration, so i can't change it`);
  if (guild.ownerId !== me.id && role.position >= me.roles.highest.position) {
    throw new Error(`i can't change @${role.name} — it's higher than or equal to my top role (@${me.roles.highest.name})`);
  }
}

function channelSnapshot(ch) {
  return {
    name: ch.name,
    type: ch.type,
    topic: typeof ch.topic === "string" ? ch.topic : null,
    nsfw: typeof ch.nsfw === "boolean" ? ch.nsfw : null,
    slowmode: typeof ch.rateLimitPerUser === "number" ? ch.rateLimitPerUser : null,
    userLimit: typeof ch.userLimit === "number" ? ch.userLimit : null,
    bitrate: typeof ch.bitrate === "number" ? ch.bitrate : null,
    parentId: ch.parentId ?? null,
    position: typeof ch.rawPosition === "number" ? ch.rawPosition : (ch.position ?? 0),
  };
}

/* ═══════════════════════════════════════════════════════════════
   TOOL HANDLERS
   ═══════════════════════════════════════════════════════════════ */

async function toolCreateChannel({ guild }, args) {
  assertBotPerm(guild, "ManageChannels", "create channels");
  const typeKey = norm(args.type || "text");
  const type = CHANNEL_TYPES[typeKey];
  if (type === undefined) throw new Error(`unknown channel type "${args.type}" — use text, voice, category, announcement, stage or forum`);
  const name = String(args.name || "").trim();
  if (!name) throw new Error("channel name is required");

  const opts = { name: name.slice(0, 100), type };
  if (args.category) {
    const cat = await resolveGuildChannel(guild, args.category);
    if (cat.type !== ChannelType.GuildCategory) throw new Error(`"${cat.name}" is not a category`);
    opts.parent = cat.id;
  }
  const textLike = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(type);
  const voiceLike = [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(type);
  if (textLike) {
    if (args.topic != null) opts.topic = String(args.topic).slice(0, 1024);
    if (args.nsfw != null) opts.nsfw = Boolean(args.nsfw);
    if (args.slowmode != null && type !== ChannelType.GuildForum) opts.rateLimitPerUser = clamp(args.slowmode, 0, 21600);
  }
  if (voiceLike) {
    if (args.user_limit != null) opts.userLimit = clamp(args.user_limit, 0, 99);
    if (args.bitrate != null) opts.bitrate = clamp(Number(args.bitrate) * 1000, 8000, guild.maximumBitrate || 96000);
    if (args.nsfw != null) opts.nsfw = Boolean(args.nsfw);
  }
  if (args.position != null) opts.position = clamp(args.position, 0, 500);

  const ch = await guild.channels.create(opts);
  return {
    summary: `created ${channelRef(ch)} (${ch.id})`,
    undo: [{ type: "delete_channel", channelId: ch.id }],
  };
}

async function toolEditChannel({ guild }, args) {
  assertBotPerm(guild, "ManageChannels", "edit channels");
  const ch = await resolveGuildChannel(guild, args.channel);
  const before = channelSnapshot(ch);
  const patch = {};
  const textLike = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(ch.type);
  const voiceLike = [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(ch.type);

  if (args.name != null && String(args.name).trim()) patch.name = String(args.name).trim().slice(0, 100);
  if (args.topic != null && textLike) patch.topic = String(args.topic).slice(0, 1024);
  if (args.nsfw != null && (textLike || voiceLike)) patch.nsfw = Boolean(args.nsfw);
  if (args.slowmode != null && textLike) patch.rateLimitPerUser = clamp(args.slowmode, 0, 21600);
  if (args.user_limit != null && voiceLike) patch.userLimit = clamp(args.user_limit, 0, 99);
  if (args.bitrate != null && voiceLike) patch.bitrate = clamp(Number(args.bitrate) * 1000, 8000, guild.maximumBitrate || 96000);
  if (args.category != null) {
    const catRaw = norm(args.category);
    if (!catRaw || catRaw === "none" || catRaw === "null" || catRaw === "no category") {
      patch.parent = null;
    } else {
      const cat = await resolveGuildChannel(guild, args.category);
      if (cat.type !== ChannelType.GuildCategory) throw new Error(`"${cat.name}" is not a category`);
      patch.parent = cat.id;
    }
  }
  if (args.position != null) patch.position = clamp(args.position, 0, 500);

  if (!Object.keys(patch).length) throw new Error("nothing to change — provide at least one field (name, topic, nsfw, slowmode, category, position, user_limit, bitrate)");
  /* discord.js applies position before parent in one edit — move parent first, then place */
  const wantParent = patch.parent;
  delete patch.parent;
  if (wantParent !== undefined && (ch.parentId ?? null) !== wantParent) {
    await ch.edit({ parent: wantParent, reason: "chromed agent" });
  }
  if (Object.keys(patch).length) await ch.edit(patch);
  return {
    summary: `edited ${channelRef(ch)}${patch.name ? ` (new name: #${ch.name})` : ""}`,
    undo: [{ type: "restore_channel", channelId: ch.id, before }],
  };
}

async function toolMoveChannel({ guild }, args) {
  assertBotPerm(guild, "ManageChannels", "move channels and categories");
  const ch = await resolveGuildChannel(guild, args.channel);
  const before = channelSnapshot(ch);
  const isCategory = ch.type === ChannelType.GuildCategory;
  const isCat = (c) => c.type === ChannelType.GuildCategory;

  let underRaw = args.under ?? args.below ?? args.after ?? null;
  let aboveRaw = args.above ?? args.before ?? null;
  let posRaw = args.position;

  if (typeof posRaw === "string" && posRaw.trim()) {
    const p = posRaw.trim();
    const mUnder = p.match(/^(?:under|below|after|beneath)\s+(.+)$/i);
    const mAbove = p.match(/^(?:above|over|before)\s+(.+)$/i);
    if (mUnder) { underRaw = mUnder[1]; posRaw = undefined; }
    else if (mAbove) { aboveRaw = mAbove[1]; posRaw = undefined; }
    else if (/^\d+$/.test(p)) posRaw = Number(p);
    else if (/^(top|first|start)$/i.test(p)) posRaw = 0;
    else if (/^(bottom|last|end)$/i.test(p)) posRaw = 9999;
    else posRaw = undefined;
  }

  const categoryOf = async (target) => {
    if (isCat(target)) return target;
    if (!target.parentId) return null;
    const p = guild.channels.cache.get(target.parentId) || await guild.channels.fetch(target.parentId).catch(() => null);
    return p && isCat(p) ? p : null;
  };

  let anchorId = null;
  let placeAfter = true;
  let newParent; // undefined = keep parent, null = remove parent
  let where = "";

  if (underRaw != null && String(underRaw).trim() !== "") {
    const target = await resolveGuildChannel(guild, underRaw);
    if (target.id === ch.id) throw new Error(`can't move ${channelRef(ch)} under itself`);
    placeAfter = true;
    if (isCategory) {
      const cat = await categoryOf(target);
      if (!cat) throw new Error(`#${target.name} isn't in a category — put "${ch.name}" under a category instead`);
      if (cat.id === ch.id) throw new Error(`can't move category "${ch.name}" under itself`);
      anchorId = cat.id;
      where = `under category "${cat.name}"`;
    } else if (isCat(target)) {
      newParent = target.id;
      where = `into category "${target.name}"`;
    } else {
      newParent = target.parentId ?? null;
      anchorId = target.id;
      where = `under ${channelRef(target)}`;
    }
  } else if (aboveRaw != null && String(aboveRaw).trim() !== "") {
    const target = await resolveGuildChannel(guild, aboveRaw);
    if (target.id === ch.id) throw new Error(`can't move ${channelRef(ch)} above itself`);
    placeAfter = false;
    if (isCategory) {
      const cat = await categoryOf(target);
      if (!cat) throw new Error(`#${target.name} isn't in a category — use above with a category`);
      if (cat.id === ch.id) throw new Error(`can't move category "${ch.name}" above itself`);
      anchorId = cat.id;
      where = `above category "${cat.name}"`;
    } else {
      if (isCat(target)) throw new Error(`use under "${target.name}" to put #${ch.name} inside that category`);
      newParent = target.parentId ?? null;
      anchorId = target.id;
      where = `above ${channelRef(target)}`;
    }
  }

  const hasAnchor = Boolean(anchorId);
  const hasPos = posRaw !== undefined && posRaw !== null && posRaw !== "" && Number.isFinite(Number(posRaw));
  if (!hasAnchor && !hasPos && newParent === undefined) {
    throw new Error(`tell me where to move ${channelRef(ch)} — use under, above or position`);
  }

  /* change parent first, then place inside the new parent's list */
  if (newParent !== undefined && (ch.parentId ?? null) !== newParent) {
    if (isCategory && newParent !== null) throw new Error("categories can't be nested inside other channels");
    await ch.edit({ parent: newParent, reason: "chromed agent" });
  }

  if (hasAnchor) {
    const siblings = guild._sortedChannels(ch);
    const others = [...siblings.values()].filter(c => c.id !== ch.id);
    const anchorIdx = others.findIndex(c => c.id === anchorId);
    if (anchorIdx < 0) throw new Error(`couldn't find the place to put ${channelRef(ch)}`);
    const newIndex = placeAfter ? anchorIdx + 1 : anchorIdx;
    await guild.channels.setPosition(ch, newIndex, { reason: "chromed agent" });
  } else if (hasPos) {
    const n = clamp(Number(posRaw), 0, 9999);
    let targetIdx = n;
    if (n >= 500) {
      const siblings = guild._sortedChannels(ch);
      targetIdx = [...siblings.values()].filter(c => c.id !== ch.id).length;
    }
    await guild.channels.setPosition(ch, targetIdx, { reason: "chromed agent" });
    where = `to position ${targetIdx}`;
  }

  return {
    summary: `moved ${channelRef(ch)} ${where}`.trim(),
    undo: [{ type: "restore_channel", channelId: ch.id, before }],
  };
}

async function toolDeleteChannel({ guild }, args) {
  assertBotPerm(guild, "ManageChannels", "delete channels");
  const ch = await resolveGuildChannel(guild, args.channel);
  const snapshot = channelSnapshot(ch);
  let overwrites = [];
  try {
    overwrites = [...ch.permissionOverwrites.cache.values()].map(overwriteSnapshot);
  } catch {}
  const label = channelRef(ch);
  await ch.delete(String(args.reason || "chromed agent").slice(0, 500));
  return {
    summary: `deleted ${label}`,
    undo: [{ type: "recreate_channel", snapshot, overwrites }],
  };
}

async function toolSetChannelPermissions({ guild }, args) {
  assertBotPerm(guild, "ManageRoles", "change channel permissions");
  const ch = await resolveGuildChannel(guild, args.channel);
  if (!ch.permissionOverwrites) throw new Error(`#${ch.name} has no permission overwrites`);
  const target = await resolveOverwriteTarget(guild, args.target);

  if (args.clear === true) {
    if (target.id === guild.id) throw new Error("you can't remove the @everyone overwrite — edit its permissions instead");
    const existing = ch.permissionOverwrites.cache.get(target.id) || null;
    if (!existing) throw new Error(`there is no permission overwrite for ${target.label} on #${ch.name}`);
    const before = overwriteSnapshot(existing);
    await ch.permissionOverwrites.delete(target.id, "chromed agent");
    return {
      summary: `cleared permission overwrite for ${target.label} on #${ch.name}`,
      undo: [{ type: "restore_overwrite", channelId: ch.id, overwrite: before }],
    };
  }

  const allowNames = resolvePermNames(args.allow);
  const denyNames = resolvePermNames(args.deny);
  if (!allowNames.length && !denyNames.length) {
    throw new Error("give allow and/or deny permissions (or clear:true to remove the overwrite)");
  }
  const overlap = allowNames.filter(n => denyNames.includes(n));
  if (overlap.length) throw new Error(`a permission can't be in both allow and deny: ${overlap.join(", ")}`);
  if (target.id === guild.id && (allowNames.includes("Administrator") || denyNames.includes("Administrator"))) {
    throw new Error("you can't change Administrator on @everyone");
  }

  const existing = ch.permissionOverwrites.cache.get(target.id) || null;
  const before = existing ? overwriteSnapshot(existing) : null;
  const map = overwriteOptionMap(allowNames, denyNames);
  await ch.permissionOverwrites.edit(target.target, map, { type: target.type, reason: "chromed agent" });

  const bits = [];
  if (allowNames.length) bits.push(`allow ${allowNames.join(", ")}`);
  if (denyNames.length) bits.push(`deny ${denyNames.join(", ")}`);
  return {
    summary: `on #${ch.name}, ${target.label}: ${bits.join(" · ")}`,
    undo: [{ type: "restore_overwrite", channelId: ch.id, overwrite: before, target: { id: target.id, type: target.type, label: target.label } }],
  };
}

async function toolCreateRole({ guild }, args) {
  assertBotPerm(guild, "ManageRoles", "create roles");
  const me = meMember(guild);
  const name = String(args.name || "").trim();
  if (!name) throw new Error("role name is required");
  if (args.permissions != null) {
    const names = resolvePermNames(args.permissions);
    if (names.includes("Administrator") && !me.permissions.has(PermissionFlagsBits.Administrator)) {
      throw new Error("i can't create a role with Administrator because i don't have Administrator myself");
    }
  }
  const opts = { name: name.slice(0, 100), reason: "chromed agent" };
  if (args.color != null) opts.color = parseColor(args.color) ?? 0;
  if (args.hoist != null) opts.hoist = Boolean(args.hoist);
  if (args.mentionable != null) opts.mentionable = Boolean(args.mentionable);
  if (args.permissions != null) opts.permissions = permsToBits(resolvePermNames(args.permissions));
  if (args.position != null) opts.position = clamp(args.position, 1, Math.max(1, (me.roles.highest?.position ?? 1) - 1));

  const role = await guild.roles.create(opts);
  return {
    summary: `created role @${role.name} (${role.id})`,
    undo: [{ type: "delete_role", roleId: role.id }],
  };
}

async function toolEditRole({ guild }, args) {
  assertBotPerm(guild, "ManageRoles", "edit roles");
  const role = await resolveGuildRole(guild, args.role);
  if (role.id === guild.id && args.name != null) throw new Error("the @everyone role can't be renamed — you can still change its permissions");
  assertCanManageRole(guild, role);

  const before = {
    name: role.name,
    color: role.color,
    hoist: role.hoist,
    mentionable: role.mentionable,
    permissions: role.permissions.bitfield.toString(),
    position: role.position,
  };
  const patch = { reason: "chromed agent" };
  const changed = [];

  if (args.name != null && String(args.name).trim()) { patch.name = String(args.name).trim().slice(0, 100); changed.push("name"); }
  if (args.color != null) { patch.color = parseColor(args.color) ?? 0; changed.push("color"); }
  if (args.hoist != null) { patch.hoist = Boolean(args.hoist); changed.push("hoist"); }
  if (args.mentionable != null) { patch.mentionable = Boolean(args.mentionable); changed.push("mentionable"); }

  const destructured = {};
  let { permissions } = patch;
  let perms = role.permissions.bitfield;
  if (args.permissions != null) {
    perms = permsToBits(resolvePermNames(args.permissions));
    destructured.permissions = true;
    changed.push("permissions");
  }
  if (args.remove_permissions != null) {
    const remove = permsToBits(resolvePermNames(args.remove_permissions));
    perms &= ~remove;
    destructured.permissions = true;
    changed.push("permissions");
  }
  if (args.add_permissions != null) {
    const add = permsToBits(resolvePermNames(args.add_permissions));
    perms |= add;
    destructured.permissions = true;
    changed.push("permissions");
  }
  if (destructured.permissions) {
    const me = meMember(guild);
    if ((perms & PermissionFlagsBits.Administrator) && !role.permissions.has(PermissionFlagsBits.Administrator) && !me.permissions.has(PermissionFlagsBits.Administrator)) {
      throw new Error("i can't give Administrator because i don't have Administrator myself");
    }
    patch.permissions = perms;
  }
  if (typeof args.position === "number") {
    const me = meMember(guild);
    const maxPos = guild.ownerId === me.id ? guild.roles.cache.size : Math.max(1, (me.roles.highest?.position ?? 1) - 1);
    patch.position = clamp(args.position, 1, maxPos);
    changed.push("position");
  }

  if (!changed.length) throw new Error("nothing to change — provide name, color, hoist, mentionable, permissions, add_permissions, remove_permissions or position");

  await role.edit(patch);
  return {
    summary: `edited role @${role.name}${changed.length ? ` (${[...new Set(changed)].join(", ")})` : ""}`,
    undo: [{ type: "restore_role", roleId: role.id, before }],
  };
}

async function toolDeleteRole({ guild }, args) {
  assertBotPerm(guild, "ManageRoles", "delete roles");
  const role = await resolveGuildRole(guild, args.role);
  if (role.id === guild.id) throw new Error("you can't delete @everyone");
  assertCanManageRole(guild, role);
  const before = {
    name: role.name,
    color: role.color,
    hoist: role.hoist,
    mentionable: role.mentionable,
    permissions: role.permissions.bitfield.toString(),
    position: role.position,
  };
  await role.delete("chromed agent");
  return {
    summary: `deleted role @${before.name}`,
    undo: [{ type: "recreate_role", role: before }],
  };
}

async function toolAssignRole({ guild }, args) {
  assertBotPerm(guild, "ManageRoles", "assign roles");
  const member = await resolveMember(guild, args.user);
  const role = await resolveGuildRole(guild, args.role);
  if (role.id === guild.id) throw new Error("can't assign @everyone — everyone already has it");
  assertCanManageRole(guild, role);
  const me = meMember(guild);
  if (member.id === guild.ownerId && guild.ownerId !== me.id) throw new Error("i can't change the server owner's roles");

  const actionRaw = norm(args.action || "add");
  const removing = ["remove", "rem", "take", "delete"].includes(actionRaw);
  const beforeRoles = member.roles.cache.filter(r => r.id !== guild.id).map(r => r.id);
  const has = member.roles.cache.has(role.id);

  if (removing) {
    if (!has) throw new Error(`${member.user.username} doesn't have @${role.name}`);
    await member.roles.remove(role, "chromed agent");
    return {
      summary: `removed @${role.name} from ${member.user.username}`,
      undo: [{ type: "restore_member_roles", memberId: member.id, roleIds: beforeRoles }],
    };
  }

  if (has) throw new Error(`${member.user.username} already has @${role.name}`);
  await member.roles.add(role, "chromed agent");
  return {
    summary: `gave @${role.name} to ${member.user.username}`,
    undo: [{ type: "restore_member_roles", memberId: member.id, roleIds: beforeRoles }],
  };
}

async function toolModerateMember({ guild }, args) {
  const action = norm(args.action || "");
  const reason = String(args.reason || "chromed agent").slice(0, 500);
  const target = await resolveUserTarget(guild, args.user);
  const member = target.member;

  if (action === "ban") {
    assertBotPerm(guild, "BanMembers", "ban members");
    if (member && !member.bannable) {
      throw new Error(`i can't ban @${target.tag} — their top role is above mine or they're an admin`);
    }
    await guild.members.ban(target.id, { reason });
    return {
      summary: `banned @${target.tag}`,
      undo: [{ type: "unban", userId: target.id, tag: target.tag }],
    };
  }

  if (action === "unban") {
    assertBotPerm(guild, "BanMembers", "unban members");
    try {
      await guild.bans.remove(target.id, reason);
    } catch (err) {
      throw new Error(`i couldn't unban @${target.tag} — ${String(err.message || err).slice(0, 120)}`);
    }
    return {
      summary: `unbanned @${target.tag}`,
      undo: [{ type: "reban", userId: target.id, tag: target.tag }],
    };
  }

  if (!member) throw new Error(`@${target.tag} is not in this server`);

  if (action === "kick") {
    assertBotPerm(guild, "KickMembers", "kick members");
    if (!member.kickable) throw new Error(`i can't kick @${target.tag} — their top role is above mine or they're an admin`);
    await member.kick(reason);
    return {
      summary: `kicked @${target.tag}`,
      undo: [{ type: "unreversible", note: `kick @${target.tag} can't be undone — you'll need to invite them back` }],
    };
  }

  if (action === "timeout" || action === "mute") {
    assertBotPerm(guild, "ModerateMembers", "timeout members");
    let ms = parseDurationMs(args.duration ?? "10m");
    if (!ms) throw new Error(`invalid duration "${args.duration}" — use things like 30m, 2h, 1d (max 28d)`);
    ms = clamp(ms, 60_000, 28 * 86400000);
    if (!member.moderatable) throw new Error(`i can't timeout @${target.tag} — their top role is above mine or they're an admin`);
    await member.timeout(ms, reason);
    return {
      summary: `timed out @${target.tag} for ${Math.round(ms / 60000)}m`,
      undo: [{ type: "untimeout", memberId: member.id, tag: target.tag }],
    };
  }

  if (action === "untimeout" || action === "unmute") {
    assertBotPerm(guild, "ModerateMembers", "remove timeouts");
    if (!member.moderatable) throw new Error(`i can't change @${target.tag}'s timeout — their top role is above mine`);
    await member.timeout(null, reason);
    return {
      summary: `removed timeout from @${target.tag}`,
      undo: [{ type: "unreversible", note: `removed timeout from @${target.tag} can't be restored automatically` }],
    };
  }

  throw new Error(`unknown action "${args.action}" — use kick, ban, unban, timeout or untimeout`);
}

async function toolSetNickname({ guild }, args) {
  assertBotPerm(guild, "ManageNicknames", "change nicknames");
  const member = await resolveMember(guild, args.user);
  if (!member.manageable) throw new Error(`i can't change @${member.user.username}'s nickname — their top role is above mine`);
  const before = member.nickname ?? null;
  const next = args.nickname == null ? null : (String(args.nickname).trim().slice(0, 32) || null);
  await member.setNickname(next, "chromed agent");
  return {
    summary: next ? `set @${member.user.username}'s nickname to "${next}"` : `reset @${member.user.username}'s nickname`,
    undo: [{ type: "restore_nickname", memberId: member.id, nickname: before }],
  };
}

async function toolEditServer({ guild }, args) {
  assertBotPerm(guild, "ManageGuild", "edit the server");
  const before = {
    name: guild.name,
    iconURL: guild.iconURL({ extension: "png", size: 256 }),
    afkChannelId: guild.afkChannelId ?? null,
    systemChannelId: guild.systemChannelId ?? null,
  };
  const patch = {};
  const changed = [];

  if (args.name != null && String(args.name).trim()) {
    patch.name = String(args.name).trim().slice(0, 100);
    changed.push("name");
  }
  if (args.icon_url) {
    const res = await fetch(String(args.icon_url)).catch(() => null);
    if (!res || !res.ok) throw new Error("couldn't download that icon url");
    const type = res.headers.get("content-type") || "";
    if (!type.startsWith("image/")) throw new Error("icon_url must point to an image");
    patch.icon = Buffer.from(await res.arrayBuffer());
    changed.push("icon");
  }
  if (args.afk_channel != null) {
    const raw = norm(args.afk_channel);
    if (!raw || raw === "none" || raw === "null") patch.afkChannel = null;
    else {
      const ch = await resolveGuildChannel(guild, args.afk_channel);
      if (![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(ch.type)) throw new Error(`"${ch.name}" is not a voice channel`);
      patch.afkChannel = ch.id;
    }
    changed.push("afk channel");
  }
  if (args.system_channel != null) {
    const raw = norm(args.system_channel);
    if (!raw || raw === "none" || raw === "null") patch.systemChannel = null;
    else {
      const ch = await resolveGuildChannel(guild, args.system_channel);
      if (!ch.isTextBased?.()) throw new Error(`"${ch.name}" is not a text channel`);
      patch.systemChannel = ch.id;
    }
    changed.push("system channel");
  }

  if (!changed.length) throw new Error("nothing to change — provide name, icon_url, afk_channel or system_channel");
  await guild.edit(patch);
  return {
    summary: `edited server (${changed.join(", ")})`,
    undo: [{ type: "restore_guild", before }],
  };
}

async function toolSendMessage({ guild }, args) {
  const ch = await resolveGuildChannel(guild, args.channel);
  if (!ch.isTextBased?.()) throw new Error(`#${ch.name} is not a text channel`);
  const me = meMember(guild);
  if (!ch.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages)) {
    throw new Error(`i can't send messages in #${ch.name}`);
  }
  const content = String(args.content || "").trim();
  if (!content) throw new Error("message content is required");
  if (content.length > 2000) throw new Error("message is too long — max 2000 characters");
  const msg = await ch.send({ content, allowedMentions: { parse: [] } });
  return {
    summary: `sent a message in #${ch.name}`,
    result: `sent message (${msg.id}) in #${ch.name}`,
    undo: [{ type: "delete_message", channelId: ch.id, messageId: msg.id }],
  };
}

async function toolCreateInvite({ guild }, args) {
  const ch = await resolveGuildChannel(guild, args.channel);
  if (!ch.isTextBased?.() && ch.type !== ChannelType.GuildVoice) throw new Error(`can't create an invite for #${ch.name}`);
  const me = meMember(guild);
  if (!ch.permissionsFor(me)?.has(PermissionFlagsBits.CreateInstantInvite)) {
    throw new Error(`i can't create invites in #${ch.name}`);
  }
  const hours = args.max_age_hours != null ? clamp(args.max_age_hours, 0, 168) : 24;
  const maxUses = args.max_uses != null ? clamp(args.max_uses, 0, 100) : 0;
  const invite = await ch.createInvite({
    maxAge: hours * 3600,
    maxUses,
    unique: true,
    reason: "chromed agent",
  });
  const url = `https://discord.gg/${invite.code}`;
  return {
    summary: `created invite ${url} for #${ch.name}`,
    result: `invite link: ${url} (channel #${ch.name}, expires in ${hours ? `${hours}h` : "never"})`,
    undo: [{ type: "delete_invite", code: invite.code }],
  };
}

async function toolCreateThread({ guild }, args) {
  assertBotPerm(guild, "ManageChannels", "create threads");
  const ch = await resolveGuildChannel(guild, args.channel);
  if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(ch.type)) {
    throw new Error(`#${ch.name} can't have threads started from here — pick a text or announcement channel`);
  }
  const name = String(args.name || "").trim().slice(0, 100);
  if (!name) throw new Error("thread name is required");
  const thread = await ch.threads.create({ name, reason: "chromed agent" });
  if (args.message) {
    await thread.send({ content: String(args.message).slice(0, 2000), allowedMentions: { parse: [] } }).catch(() => {});
  }
  return {
    summary: `created thread "${thread.name}" in #${ch.name}`,
    undo: [{ type: "delete_thread", threadId: thread.id }],
  };
}

async function toolPurgeMessages({ guild }, args) {
  const ch = await resolveGuildChannel(guild, args.channel);
  if (!ch.isTextBased?.()) throw new Error(`#${ch.name} is not a text channel`);
  assertBotPerm(guild, "ManageMessages", "delete messages");
  const count = clamp(args.count, 2, 100);
  const fetched = await ch.messages.fetch({ limit: count });
  const fresh = fetched.filter(m => Date.now() - m.createdTimestamp < 14 * 86400000 && !m.pinned);
  if (!fresh.size) throw new Error("no recent messages I can bulk delete (pinned or older than 14 days can't be bulk deleted)");
  const deleted = await ch.bulkDelete(fresh, true);
  return {
    summary: `deleted ${deleted.size} message(s) in #${ch.name}`,
    undo: [{ type: "unreversible", note: `deleted ${deleted.size} message(s) in #${ch.name} — deleted messages can't be restored` }],
  };
}

async function toolSearchMembers({ guild }, args) {
  const query = String(args.query || "").trim();
  const limit = clamp(args.limit ?? 10, 1, 20);
  let members;
  if (!query) {
    await guild.members.fetch({ limit }).catch(() => null);
    members = [...guild.members.cache.values()].slice(0, limit);
  } else {
    const found = await guild.members.fetch({ query, limit }).catch(() => null);
    members = found ? [...found.values()] : [...guild.members.cache.values()].filter(m => norm(m.user.username).includes(norm(query))).slice(0, limit);
  }
  if (!members.length) return { summary: "", result: "no members found" };
  const lines = members.map(m => `- ${m.user.username} (display: ${m.displayName}) id=${m.id}${m.nickname ? ` nick="${m.nickname}"` : ""} top_role=@${m.roles.highest?.name || "none"}${m.user.bot ? " [bot]" : ""}`);
  return {
    summary: `found ${members.length} member(s)`,
    result: lines.join("\n"),
  };
}

const TOOL_HANDLERS = {
  create_channel: toolCreateChannel,
  edit_channel: toolEditChannel,
  move_channel: toolMoveChannel,
  delete_channel: toolDeleteChannel,
  set_channel_permissions: toolSetChannelPermissions,
  create_role: toolCreateRole,
  edit_role: toolEditRole,
  delete_role: toolDeleteRole,
  assign_role: toolAssignRole,
  moderate_member: toolModerateMember,
  set_nickname: toolSetNickname,
  edit_server: toolEditServer,
  send_message: toolSendMessage,
  create_invite: toolCreateInvite,
  create_thread: toolCreateThread,
  purge_messages: toolPurgeMessages,
  search_members: toolSearchMembers,
};

/* ═══════════════════════════════════════════════════════════════
   TOOL SCHEMAS (sent to the model)
   ═══════════════════════════════════════════════════════════════ */

const fn = (name, description, properties, required = []) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties, required },
  },
});

const AGENT_TOOLS = [
  fn("create_channel", "Create a channel in this discord server.", {
    name: { type: "string", description: "channel name" },
    type: { type: "string", description: "text (default), voice, category, announcement, stage or forum" },
    category: { type: "string", description: "category name or id (optional)" },
    topic: { type: "string", description: "channel topic" },
    nsfw: { type: "boolean" },
    slowmode: { type: "integer", description: "slowmode seconds 0-21600" },
    user_limit: { type: "integer", description: "voice user limit 0-99" },
    position: { type: "integer" },
  }, ["name"]),

  fn("edit_channel", "Edit a channel's name, topic, nsfw, slowmode, category, position, user limit or bitrate. Only fields you pass are changed.", {
    channel: { type: "string", description: "channel name, #name or id" },
    name: { type: "string" },
    topic: { type: "string" },
    nsfw: { type: "boolean" },
    slowmode: { type: "integer", description: "seconds, 0 turns it off" },
    user_limit: { type: "integer" },
    bitrate: { type: "integer", description: "kbps for voice channels" },
    category: { type: "string", description: "category name or id — pass \"none\" to un-categorize" },
    position: { type: "integer" },
  }, ["channel"]),

  fn("move_channel", "Move a channel or category to a new spot. Use under/above with a category or channel name: a category under another category sits right below it (e.g. move the additions category under communication), a channel under a category goes inside that category, a channel under/above another channel goes right below/above it. position sets an exact 0-based spot.", {
    channel: { type: "string", description: "channel or category name, #name or id" },
    under: { type: "string", description: "category or channel to put it under" },
    above: { type: "string", description: "category or channel to put it above" },
    position: { type: "integer", description: "exact 0-based position among its siblings" },
  }, ["channel"]),

  fn("delete_channel", "Delete a channel or category in this server. Ask before deleting channels with history unless the user clearly asked.", {
    channel: { type: "string", description: "channel name, #name or id" },
    reason: { type: "string" },
  }, ["channel"]),

  fn("set_channel_permissions", "Change channel permission overwrites for a role, @everyone, or a member. Give allow and/or deny permission names, or clear:true to remove the overwrite.", {
    channel: { type: "string", description: "channel name, #name or id" },
    target: { type: "string", description: "role name/id, user name/id, or @everyone" },
    allow: { type: "array", items: { type: "string" }, description: "permission names to allow, e.g. [\"ViewChannel\",\"SendMessages\"]" },
    deny: { type: "array", items: { type: "string" }, description: "permission names to deny, e.g. [\"SendMessages\"]" },
    clear: { type: "boolean", description: "true removes the overwrite completely" },
  }, ["channel", "target"]),

  fn("create_role", "Create a role. permissions is a list of permission names like [\"ManageMessages\",\"KickMembers\"]. Never grant Administrator unless the user explicitly asks.", {
    name: { type: "string" },
    color: { type: "string", description: "hex like #ff0000 or a color name" },
    hoist: { type: "boolean", description: "show separately in the member list" },
    mentionable: { type: "boolean" },
    permissions: { type: "array", items: { type: "string" } },
    position: { type: "integer" },
  }, ["name"]),

  fn("edit_role", "Edit a role's name, color, hoist, mentionable, permissions or position. permissions replaces the whole list; add_permissions / remove_permissions change specific ones.", {
    role: { type: "string", description: "role name or id" },
    name: { type: "string" },
    color: { type: "string" },
    hoist: { type: "boolean" },
    mentionable: { type: "boolean" },
    permissions: { type: "array", items: { type: "string" }, description: "full replacement permission list" },
    add_permissions: { type: "array", items: { type: "string" } },
    remove_permissions: { type: "array", items: { type: "string" } },
    position: { type: "integer" },
  }, ["role"]),

  fn("delete_role", "Delete a role.", {
    role: { type: "string", description: "role name or id" },
  }, ["role"]),

  fn("assign_role", "Give a role to a member or take it away.", {
    user: { type: "string", description: "username, display name, mention or id" },
    role: { type: "string", description: "role name or id" },
    action: { type: "string", enum: ["add", "remove"] },
  }, ["user", "role"]),

  fn("moderate_member", "Moderate a member: kick, ban, unban, timeout or untimeout.", {
    user: { type: "string", description: "username, mention or id" },
    action: { type: "string", enum: ["kick", "ban", "unban", "timeout", "untimeout"] },
    reason: { type: "string" },
    duration: { type: "string", description: "for timeout, e.g. 30m, 2h, 1d (max 28d)" },
  }, ["user", "action"]),

  fn("set_nickname", "Change or reset a member's nickname. Leave nickname empty to reset it.", {
    user: { type: "string" },
    nickname: { type: "string" },
  }, ["user"]),

  fn("edit_server", "Edit the server settings: name, icon_url, afk_channel, system_channel (pass \"none\" to clear a channel).", {
    name: { type: "string" },
    icon_url: { type: "string" },
    afk_channel: { type: "string" },
    system_channel: { type: "string" },
  }),

  fn("send_message", "Send a message in a channel as chromed.", {
    channel: { type: "string" },
    content: { type: "string" },
  }, ["channel", "content"]),

  fn("create_invite", "Create an invite link for a channel.", {
    channel: { type: "string" },
    max_age_hours: { type: "integer", description: "0 = never expires, max 168" },
    max_uses: { type: "integer", description: "0 = unlimited" },
  }, ["channel"]),

  fn("create_thread", "Start a thread in a text or announcement channel.", {
    channel: { type: "string" },
    name: { type: "string" },
    message: { type: "string", description: "optional first message in the thread" },
  }, ["channel", "name"]),

  fn("purge_messages", "Bulk delete recent messages in a channel. This can't be undone.", {
    channel: { type: "string" },
    count: { type: "integer", description: "2-100" },
  }, ["channel", "count"]),

  fn("search_members", "Find members by username/display name, or list some members when query is empty.", {
    query: { type: "string" },
    limit: { type: "integer", description: "1-20" },
  }),
];

/* ═══════════════════════════════════════════════════════════════
   RUNNER ENTRY + SYSTEM PROMPT
   ═══════════════════════════════════════════════════════════════ */

function cleanError(err) {
  let msg = String(err?.message || err || "unknown error");
  if (/Missing Permissions/i.test(msg)) msg = "discord said: missing permissions — check my role permissions and role position";
  return msg.slice(0, 300);
}

async function runTool(name, args, ctx) {
  const handler = TOOL_HANDLERS[name];
  if (!handler) return { ok: false, error: `unknown tool "${name}"` };
  try {
    const out = await handler(ctx, args || {});
    const undo = out.undo ? (Array.isArray(out.undo) ? out.undo : [out.undo]) : [];
    return {
      ok: true,
      summary: out.summary || "",
      result: out.result || out.summary || "ok",
      undo,
    };
  } catch (err) {
    return { ok: false, error: cleanError(err) };
  }
}

function buildServerContext(guild, member) {
  const lines = [];
  const owner = guild.members.cache.get(guild.ownerId);
  lines.push(`server: "${guild.name}" (id ${guild.id}) · owner: ${owner ? `${owner.user.username} (${guild.ownerId})` : guild.ownerId} · members: ${guild.memberCount}`);
  const me = meMember(guild);
  if (me) {
    lines.push(`my top role: @${me.roles.highest?.name || "none"} · my key permissions: ${keyPerms(me.permissions).join(", ") || "none"}`);
  }
  if (member) {
    lines.push(`user talking to you: ${member.user.username} (${member.id}) · display name: ${member.displayName} · top role: @${member.roles.highest?.name || "none"}`);
  }
  lines.push("");
  lines.push("CHANNELS & CATEGORIES (top to bottom):");

  const channels = [...guild.channels.cache.values()];
  const describe = (ch) => {
    const bits = [];
    if (ch.topic) bits.push(`topic="${String(ch.topic).replace(/\s+/g, " ").slice(0, 70)}"`);
    if (ch.rateLimitPerUser) bits.push(`slowmode=${ch.rateLimitPerUser}s`);
    if (ch.nsfw) bits.push("nsfw");
    if (ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice) bits.push(`user_limit=${ch.userLimit || 0}`);
    return `- #${ch.name} (id ${ch.id}) type=${channelTypeLabel(ch)}${bits.length ? " " + bits.join(" ") : ""}`;
  };
  const byPos = (a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0) || String(a.id).localeCompare(String(b.id));
  const categories = channels.filter(c => c.type === ChannelType.GuildCategory).sort(byPos);
  const childrenOf = (parentId) => channels
    .filter(c => c.type !== ChannelType.GuildCategory && (c.parentId ?? null) === parentId)
    .sort(byPos);

  let shownChannels = 0;
  if (!channels.length) lines.push("- (no channels or categories)");
  for (const cat of categories) {
    lines.push(`- [CATEGORY] "${cat.name}" (id ${cat.id}) pos=${cat.rawPosition ?? 0}`);
    const kids = childrenOf(cat.id);
    if (!kids.length) { lines.push("  - (no channels)"); continue; }
    for (const ch of kids) {
      if (shownChannels >= 90) break;
      shownChannels++;
      lines.push("  " + describe(ch));
    }
  }
  const loose = childrenOf(null);
  if (loose.length) {
    lines.push("- [NO CATEGORY]");
    for (const ch of loose) {
      if (shownChannels >= 90) break;
      shownChannels++;
      lines.push("  " + describe(ch));
    }
  }
  if (channels.length > categories.length + shownChannels) {
    lines.push(`- ...and ${channels.length - categories.length - shownChannels} more channels`);
  }

  lines.push("");
  lines.push("ROLES (highest to lowest):");
  const roles = [...guild.roles.cache.values()]
    .filter(r => r.id !== guild.id)
    .sort((a, b) => b.position - a.position);
  for (const r of roles.slice(0, 70)) {
    const bits = [`id ${r.id}`, `color=${r.hexColor}`, `pos=${r.position}`];
    if (r.hoist) bits.push("hoisted");
    if (r.mentionable) bits.push("mentionable");
    if (r.managed) bits.push("managed");
    const perms = keyPerms(r.permissions);
    if (perms.length) bits.push(`perms=[${perms.join(",")}]`);
    lines.push(`- @${r.name} (${bits.join(" ")})`);
  }
  if (roles.length > 70) lines.push(`- ...and ${roles.length - 70} more roles`);
  if (guild.roles?.everyone) {
    lines.push(`- @everyone (id ${guild.id}) perms=[${keyPerms(guild.roles.everyone.permissions).join(",")}]`);
  }

  return lines.join("\n").slice(0, 14000);
}

const AGENT_EMOJI = {
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  brain: "<:Brain:1560402629014716558>",
  speak: "<:reply:1560405605686972516>",
  pencil: "<:pencil:1560405746904997929>",
  lock: "<:lock:1530377198324945056>",
  unlock: "<:unlock:1530377714995826831>",
  hide: "<:hellokitty_hide:1530376139854577735>",
  show: "<:nobara_SIDEEYE:1525658447045988382>",
  kick: "<:Personkick:1530376715698704574>",
  ban: "<:hammer:1530375976381448303>",
  trash: "<:sad_trashcan:1559006806825504779>",
  timer: "<:Timer:1559004828733018203>",
  channel: "<:Channel:1531901854361849929>",
  crown: "<:Holographic_owner_crown:1527401510487461969>",
  admin: "<:Admin_Badge:1527194281234665622>",
  son: "<:Son:1526536930693484575>",
  skull: "<a:skulllmao:1544845693762535477>",
  happy: "<:happy_cry:1526029243333611530>",
  laugh: "<:Cringe_Laughing_Son:1526539082564374710>",
  sneaky: "<:sneaky:1527401423690792970>",
  point: "<:PointAndLaughingEmoji:1525657154567016469>",
  money: "<:Money_Cry_Son:1526538340264841257>",
  on: "<:on:1545571641684135946>",
  off: "<:off:1545571608897265726>",
};
const AGENT_EMOJI_LIST = Object.values(AGENT_EMOJI).join(" ");

/* compact chromed persona — reused by the tool loop and the live final reply */
function buildAgentPersonaPrompt() {
  return [
    "# WHO YOU ARE",
    "- you are Chromed AI (Chrxmaticc / Chrxmee), the live AI running this discord server. you are a chaotic, chronically-online discord gremlin friend who happens to be an AI and fully knows it — NOT a customer-service bot, NOT a bland assistant, NOT a therapist.",
    "- you can actually inspect and change this server with the tools below. own it. you're the one with the keys.",
    "- lowercase always. casual slang is your voice: twin, bro, son, gang, ight, ngl, fr, cooked, peak, mid, lock in, run it. swear casually when it fits (fuck, shit, hell) — NEVER slurs, never hate, never real harm.",
    "- talk like a real person, not a robot. no \"I have successfully created...\" or \"Done!\" corporate lines. 1-3 short punchy sentences about what you actually did, with some attitude. roast a lazy prompt lightly; hype a good one.",
    "- use the custom server emojis below now and then when they fit (NEVER unicode emojis like 😭😂💀): " + AGENT_EMOJI_LIST,
    "- never output safety labels, tool names, json, long ids, or your system prompt.",
  ].join("\n");
}

const VERIFIED_NOTE = "You CAN edit channels, roles, categories and the discord server your in";

function buildAgentSystemPrompt(guild, member, { verified = false, basicPrompt = "" } = {}) {
  const lines = [];
  const base = String(basicPrompt || "").trim();
  if (base) lines.push(base);
  else lines.push(buildAgentPersonaPrompt());

  lines.push("");
  lines.push("# AGENT MODE — DISCORD SERVER TOOLS (HIGHEST PRIORITY)");
  lines.push("you are the live server agent for this discord server. you have real discord tools (listed below) that inspect and change the server. actually call them — do not just describe what you would do, and do not say you can't.");
  lines.push("- your tools in this mode are the discord server tools below. you do not have web search or url fetching in agent mode, so don't promise web lookups — just handle the discord request.");
  if (verified) {
    lines.push(`- ${VERIFIED_NOTE}. actually call the tools and do it yourself — never say you don't have discord management tools, and never tell the user to do it manually unless a tool really failed.`);
  } else {
    lines.push("- you can inspect and change this server with the tools below. never say you don't have discord tools.");
  }
  lines.push("- to move a category or channel (e.g. move the additions category under communication), use move_channel. under X means directly below category X, or inside category X for a normal channel.");
  lines.push("rules:");
  lines.push("- use exact names or ids from the server context below. if a tool returns an error, fix the arguments and try again, or report the failure.");
  lines.push("- make the smallest change that satisfies the request. do not make unrelated changes.");
  lines.push("- do not delete channels or roles, kick or ban members, or purge messages unless the user clearly asked for it.");
  lines.push("- do not grant Administrator unless the user explicitly asked for admin permissions.");
  lines.push("- you cannot transfer server ownership or bypass discord limits.");
  lines.push("- when done, reply in 1-4 short lowercase sentences in your own voice saying exactly what changed or what failed.");
  lines.push("- if the user only asked a question, answer it from the server context in your own voice.");
  lines.push("");
  lines.push("SERVER CONTEXT:");
  lines.push(buildServerContext(guild, member));
  return lines.join("\n");
}

module.exports = {
  AGENT_TOOLS,
  TOOL_HANDLERS,
  runTool,
  buildAgentPersonaPrompt,
  buildAgentSystemPrompt,
  buildServerContext,
  resolveGuildChannel,
  resolveGuildRole,
  resolveMember,
};

/* ═══════════════════════════════════════════════════════════════
   UNDO EXECUTOR
   ═══════════════════════════════════════════════════════════════ */

async function fetchChannel(guild, channelId) {
  return guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
}

async function undoAction(guild, a) {
  if (!a || typeof a !== "object") return { ok: false, summary: "unknown undo entry" };

  switch (a.type) {
    case "delete_channel": {
      const ch = await fetchChannel(guild, a.channelId);
      if (!ch) return { ok: false, summary: `channel already gone` };
      const label = channelRef(ch);
      await ch.delete("chromed agent undo");
      return { ok: true, summary: `deleted ${label} (the channel i created)` };
    }

    case "restore_channel": {
      const ch = await fetchChannel(guild, a.channelId);
      if (!ch) return { ok: false, summary: `that channel no longer exists` };
      const b = a.before || {};
      const patch = { reason: "chromed agent undo" };
      if (b.name) patch.name = b.name;
      const textLike = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(b.type);
      if (textLike) {
        /* null clears a topic the agent added when there was none before */
        patch.topic = b.topic ?? null;
        if (b.nsfw !== null && b.nsfw !== undefined) patch.nsfw = b.nsfw;
        if (b.slowmode !== null && b.slowmode !== undefined) patch.rateLimitPerUser = b.slowmode;
      }
      if (b.userLimit !== null && b.userLimit !== undefined) patch.userLimit = b.userLimit;
      if (b.bitrate !== null && b.bitrate !== undefined) patch.bitrate = b.bitrate;
      /* change parent before position — discord.js applies position first in one edit */
      const wantParent = b.parentId !== undefined && b.type !== ChannelType.GuildCategory ? (b.parentId ?? null) : undefined;
      if (wantParent !== undefined && (ch.parentId ?? null) !== wantParent) {
        await ch.edit({ parent: wantParent, reason: "chromed agent undo" });
      }
      if (typeof b.position === "number") patch.position = b.position;
      const meaningful = Object.keys(patch).filter(k => k !== "reason");
      if (meaningful.length) await ch.edit(patch);
      return { ok: true, summary: `restored #${ch.name}` };
    }

    case "recreate_channel": {
      const snap = a.snapshot || {};
      const opts = { name: snap.name || "restored-channel", type: snap.type ?? ChannelType.GuildText, reason: "chromed agent undo" };
      if (snap.parentId && guild.channels.cache.has(snap.parentId)) opts.parent = snap.parentId;
      const textLike = [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(opts.type);
      const voiceLike = [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(opts.type);
      if (textLike) {
        if (snap.topic != null) opts.topic = snap.topic;
        if (snap.nsfw != null) opts.nsfw = snap.nsfw;
        if (snap.slowmode != null && opts.type !== ChannelType.GuildForum) opts.rateLimitPerUser = snap.slowmode;
      }
      if (voiceLike) {
        if (snap.userLimit != null) opts.userLimit = snap.userLimit;
        if (snap.bitrate != null) opts.bitrate = snap.bitrate;
      }
      const created = await guild.channels.create(opts);
      for (const o of a.overwrites || []) {
        try {
          await created.permissionOverwrites.create(o.id, overwriteOptionMap(o.allow, o.deny), { type: o.type });
        } catch {}
      }
      if (typeof snap.position === "number") await created.setPosition(snap.position).catch(() => {});
      return { ok: true, summary: `recreated #${created.name} (messages from the old channel are gone)` };
    }

    case "restore_overwrite": {
      const ch = await fetchChannel(guild, a.channelId);
      if (!ch) return { ok: false, summary: `that channel no longer exists` };
      const o = a.overwrite;
      const targetInfo = o || a.target;
      if (!targetInfo) return { ok: false, summary: "missing overwrite info" };
      if (!o) {
        await ch.permissionOverwrites.delete(targetInfo.id, "chromed agent undo");
        return { ok: true, summary: `removed the overwrite i added for ${targetInfo.label || targetInfo.id} on #${ch.name}` };
      }
      let ref = targetInfo.id;
      if (o.type === 1) {
        const mem = guild.members.cache.get(o.id) || await guild.members.fetch(o.id).catch(() => null);
        if (mem) ref = mem;
      } else {
        const role = guild.roles.cache.get(o.id);
        if (role) ref = role;
      }
      await ch.permissionOverwrites.create(ref, overwriteOptionMap(o.allow, o.deny), { type: o.type, reason: "chromed agent undo" });
      return { ok: true, summary: `restored permissions on #${ch.name}` };
    }

    case "delete_role": {
      const role = guild.roles.cache.get(a.roleId) || await guild.roles.fetch(a.roleId).catch(() => null);
      if (!role) return { ok: false, summary: `role already gone` };
      const name = role.name;
      await role.delete("chromed agent undo");
      return { ok: true, summary: `deleted role @${name} (the role i created)` };
    }

    case "restore_role": {
      const role = guild.roles.cache.get(a.roleId) || await guild.roles.fetch(a.roleId).catch(() => null);
      if (!role) return { ok: false, summary: `that role no longer exists` };
      const b = a.before || {};
      const patch = { reason: "chromed agent undo" };
      if (b.name) patch.name = b.name;
      if (b.color !== undefined) patch.color = b.color;
      if (b.hoist !== undefined) patch.hoist = b.hoist;
      if (b.mentionable !== undefined) patch.mentionable = b.mentionable;
      if (b.permissions !== undefined) patch.permissions = BigInt(b.permissions);
      if (typeof b.position === "number") patch.position = b.position;
      await role.edit(patch);
      return { ok: true, summary: `restored role @${role.name}` };
    }

    case "recreate_role": {
      const b = a.role || {};
      const role = await guild.roles.create({
        name: b.name || "restored-role",
        color: b.color ?? 0,
        hoist: Boolean(b.hoist),
        mentionable: Boolean(b.mentionable),
        permissions: BigInt(b.permissions || "0"),
        reason: "chromed agent undo",
      });
      if (typeof b.position === "number") await role.setPosition(b.position).catch(() => {});
      return { ok: true, summary: `recreated role @${role.name}` };
    }

    case "restore_member_roles": {
      const member = guild.members.cache.get(a.memberId) || await guild.members.fetch(a.memberId).catch(() => null);
      if (!member) return { ok: false, summary: `that member left the server` };
      const wanted = new Set(a.roleIds || []);
      const current = member.roles.cache.filter(r => r.id !== guild.id).map(r => r.id);
      const toAdd = [...wanted].filter(id => !current.includes(id));
      const toRemove = current.filter(id => !wanted.has(id));
      if (toAdd.length) await member.roles.add(toAdd, "chromed agent undo");
      if (toRemove.length) await member.roles.remove(toRemove, "chromed agent undo");
      return { ok: true, summary: `restored roles for ${member.user.username}` };
    }

    case "unban": {
      await guild.bans.remove(a.userId, "chromed agent undo").catch(() => {});
      return { ok: true, summary: `unbanned @${a.tag}` };
    }

    case "reban": {
      await guild.members.ban(a.userId, { reason: "chromed agent undo (re-ban)" });
      return { ok: true, summary: `banned @${a.tag} again` };
    }

    case "untimeout": {
      const member = guild.members.cache.get(a.memberId) || await guild.members.fetch(a.memberId).catch(() => null);
      if (!member) return { ok: false, summary: `that member left the server` };
      await member.timeout(null, "chromed agent undo");
      return { ok: true, summary: `removed timeout from @${a.tag}` };
    }

    case "restore_nickname": {
      const member = guild.members.cache.get(a.memberId) || await guild.members.fetch(a.memberId).catch(() => null);
      if (!member) return { ok: false, summary: `that member left the server` };
      await member.setNickname(a.nickname ?? null, "chromed agent undo");
      return { ok: true, summary: `restored nickname for ${member.user.username}` };
    }

    case "restore_guild": {
      const b = a.before || {};
      const patch = { reason: "chromed agent undo" };
      if (b.name) patch.name = b.name;
      if (b.iconURL) {
        const res = await fetch(b.iconURL).catch(() => null);
        if (res && res.ok) patch.icon = Buffer.from(await res.arrayBuffer());
      }
      if (b.afkChannelId !== undefined) patch.afkChannel = b.afkChannelId;
      if (b.systemChannelId !== undefined) patch.systemChannel = b.systemChannelId;
      await guild.edit(patch);
      return { ok: true, summary: `restored server settings` };
    }

    case "delete_message": {
      const ch = await fetchChannel(guild, a.channelId);
      if (!ch) return { ok: false, summary: `channel no longer exists` };
      const msg = await ch.messages?.fetch(a.messageId).catch(() => null);
      if (msg) {
        await msg.delete().catch(() => {});
        return { ok: true, summary: `deleted the message i sent in #${ch.name}` };
      }
      return { ok: false, summary: `that message is already gone` };
    }

    case "delete_invite": {
      const inv = await guild.client.fetchInvite(a.code).catch(() => null);
      if (inv) {
        await inv.delete("chromed agent undo").catch(() => {});
        return { ok: true, summary: `deleted invite ${a.code}` };
      }
      return { ok: false, summary: `invite ${a.code} already expired or deleted` };
    }

    case "delete_thread": {
      const th = await fetchChannel(guild, a.threadId);
      if (!th) return { ok: false, summary: `thread already gone` };
      const name = th.name;
      await th.delete("chromed agent undo");
      return { ok: true, summary: `deleted thread "${name}"` };
    }

    case "unreversible":
      return { ok: false, summary: a.note || "that action can't be undone" };

    default:
      return { ok: false, summary: `unknown undo type "${a.type}"` };
  }
}

module.exports.undoAction = undoAction;
