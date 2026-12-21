// websiteBridge.js — lets the Chromed website look at and manage Discord servers through the bot.
// Only requests that carry the shared DISCORD_BRIDGE_SECRET (header x-chromed-secret) are accepted.
// The website sends the linked Discord account id as "actor". Read actions need that account to be
// a member of the server. Server changes need the Administrator permission (or server ownership).

const crypto = require("node:crypto");
const express = require("express");
const { ChannelType, PermissionFlagsBits } = require("discord.js");
const { stripMassPings, NO_MENTIONS } = require("./mentions");
const agentTools = require("../cogs/agent/tools");

class BridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const CHANNEL_LABEL = {
  [ChannelType.GuildText]: "text",
  [ChannelType.GuildVoice]: "voice",
  [ChannelType.GuildCategory]: "category",
  [ChannelType.GuildAnnouncement]: "announcement",
  [ChannelType.GuildStageVoice]: "stage",
  [ChannelType.GuildForum]: "forum",
};

function cleanError(err) {
  let msg = String(err?.message || err || "unknown error");
  if (/Missing Permissions/i.test(msg)) msg = "discord said: missing permissions — check the bot's role permissions and role position";
  return msg.slice(0, 240);
}

function secretMatches(req) {
  const want = String(process.env.DISCORD_BRIDGE_SECRET || "");
  if (!want) return false;
  const got = String(req.headers["x-chromed-secret"] || "");
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseInviteCode(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const m = s.match(/(?:discord\.gg|discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]+)/i);
  if (m) return m[1];
  if (/^[A-Za-z0-9-]{2,64}$/.test(s)) return s;
  return "";
}

function botInviteUrl(client, guildId) {
  const id = client.user?.id;
  if (!id) return "";
  const p = new URLSearchParams({ client_id: id, permissions: "8", scope: "bot applications.commands" });
  if (guildId) {
    p.set("guild_id", String(guildId));
    p.set("disable_guild_select", "true");
  }
  return `https://discord.com/oauth2/authorize?${p.toString()}`;
}

async function ensureReady(guild, client) {
  try {
    if (!guild.members?.me) await guild.members.fetch(client.user.id);
  } catch {}
  try {
    if (!guild.channels.cache.size) await guild.channels.fetch();
  } catch {}
  try {
    if (!guild.roles.cache.size) await guild.roles.fetch();
  } catch {}
}

async function actorInfo(client, guild, actorId) {
  if (!/^\d{5,25}$/.test(String(actorId || ""))) return { member: false, admin: false, owner: false };
  const member = await guild.members.fetch(actorId).catch(() => null);
  if (!member) return { member: false, admin: false, owner: false };
  const owner = guild.ownerId === actorId;
  const admin = owner || member.permissions.has(PermissionFlagsBits.Administrator);
  return { member: true, admin, owner };
}

/** Find the guild the request is about, from an invite link, a guild id, or a server name. */
async function resolveGuild(client, payload) {
  const inviteCode = parseInviteCode(payload.invite);
  if (inviteCode) {
    const invite = await client.fetchInvite(inviteCode, { withCounts: true }).catch((err) => {
      throw new BridgeError("bad_invite", `that invite is not valid or it expired (${cleanError(err)})`);
    });
    const inviteGuild = invite.guild || null;
    let guild = null;
    if (inviteGuild?.id) {
      guild = client.guilds.cache.get(inviteGuild.id) || (await client.guilds.fetch(inviteGuild.id).catch(() => null));
    }
    return { guild, invite, inviteGuild };
  }
  const raw = String(payload.server || payload.guild_id || "").trim();
  if (!raw) throw new BridgeError("no_server", "say which server: share an invite link or the server name/id.");
  if (/^\d{5,25}$/.test(raw)) {
    const guild = client.guilds.cache.get(raw) || (await client.guilds.fetch(raw).catch(() => null));
    if (!guild) throw new BridgeError("needs_bot", "the bot is not in that server yet.");
    return { guild, invite: null, inviteGuild: null };
  }
  const q = raw.toLowerCase();
  const all = [...client.guilds.cache.values()];
  const exact = all.find((g) => String(g.name).toLowerCase() === q) || all.find((g) => String(g.name).toLowerCase().includes(q));
  if (exact) return { guild: exact, invite: null, inviteGuild: null };
  const maybeCode = parseInviteCode(raw);
  if (maybeCode && maybeCode !== raw) return resolveGuild(client, { invite: raw });
  throw new BridgeError("server_not_found", `i couldn't find a server called "${raw}" that the bot is in. share an invite link instead.`);
}

function serverSummary(guild) {
  return {
    id: guild.id,
    name: guild.name,
    icon: guild.iconURL ? guild.iconURL({ size: 128 }) : null,
    description: guild.description || "",
    members: guild.memberCount ?? null,
    created: guild.createdAt ? guild.createdAt.toISOString() : null,
  };
}

function listChannels(guild) {
  return [...guild.channels.cache.values()]
    .filter((ch) => ch && typeof ch.isThread === "function" && !ch.isThread() && ch.type !== ChannelType.GuildDirectory)
    .sort((a, b) => (a.rawPosition ?? a.position ?? 0) - (b.rawPosition ?? b.position ?? 0))
    .slice(0, 150)
    .map((ch) => ({
      id: ch.id,
      name: ch.name,
      type: CHANNEL_LABEL[ch.type] || "channel",
      category: ch.parent?.name || null,
      ...(ch.topic ? { topic: String(ch.topic).slice(0, 160) } : {}),
      ...(ch.nsfw ? { nsfw: true } : {}),
    }));
}

function listRoles(guild) {
  return [...guild.roles.cache.values()]
    .filter((r) => r && r.id !== guild.id)
    .sort((a, b) => b.position - a.position)
    .slice(0, 100)
    .map((r) => ({
      id: r.id,
      name: r.name,
      color: r.hexColor && r.hexColor !== "#000000" ? r.hexColor : null,
      position: r.position,
      hoist: Boolean(r.hoist),
      mentionable: Boolean(r.mentionable),
      admin: r.permissions.has(PermissionFlagsBits.Administrator),
      managed: Boolean(r.managed),
    }));
}

async function listMembers(guild, query, limit) {
  const q = String(query || "").trim();
  let members = [];
  if (q) {
    const found = await guild.members.fetch({ query: q, limit }).catch(() => null);
    if (found) members = [...found.values()];
    if (!members.length) {
      const needle = q.toLowerCase();
      members = [...guild.members.cache.values()]
        .filter((m) => `${m.user?.username || ""} ${m.displayName || ""}`.toLowerCase().includes(needle))
        .slice(0, limit);
    }
  } else {
    await guild.members.fetch({ limit }).catch(() => null);
    members = [...guild.members.cache.values()].slice(0, limit);
  }
  return members.map((m) => ({
    id: m.id,
    username: m.user?.username || "unknown",
    name: m.displayName || m.user?.username || "unknown",
    nickname: m.nickname || null,
    top_role: m.roles?.highest?.name || null,
    bot: Boolean(m.user?.bot),
  }));
}

async function readMessages(guild, channelRef, limit) {
  if (!channelRef) throw new BridgeError("no_channel", "say which channel to read.");
  const ch = await agentTools.resolveGuildChannel(guild, channelRef);
  if (!ch || typeof ch.messages?.fetch !== "function") throw new BridgeError("not_text_channel", `#${ch?.name || channelRef} is not a text channel i can read.`);
  const msgs = await ch.messages.fetch({ limit }).catch((err) => {
    throw new BridgeError("cannot_read", `i can't read #${ch.name}: ${cleanError(err)}`);
  });
  return {
    channel: { id: ch.id, name: ch.name },
    messages: [...msgs.values()]
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map((m) => ({
        author: m.author?.username || "unknown",
        bot: Boolean(m.author?.bot),
        content: String(m.content || "").slice(0, 600),
        at: new Date(m.createdTimestamp).toISOString(),
      })),
  };
}

/** Work out who to DM: "me" = the linked user, or an id, mention, or username in a shared server. */
async function resolveDmUser(client, actorId, targetRaw) {
  const raw = String(targetRaw ?? "me").trim();
  if (!raw || /^(me|myself|self|the user|user|owner)$/i.test(raw)) return client.users.fetch(actorId);
  const mention = raw.match(/^<@!?(\d+)>$/);
  if (mention) return client.users.fetch(mention[1]);
  if (/^\d{5,25}$/.test(raw)) return client.users.fetch(raw);

  const needle = raw.replace(/^@/, "").toLowerCase().replace(/#\d{4}$/, "");
  if (!needle) return client.users.fetch(actorId);
  const guilds = [...client.guilds.cache.values()].slice(0, 40);
  for (const guild of guilds) {
    const actor = guild.members.cache.get(actorId) || (await guild.members.fetch(actorId).catch(() => null));
    if (!actor) continue;
    const found = await guild.members.fetch({ query: needle, limit: 5 }).catch(() => null);
    const list = found ? [...found.values()] : [];
    const hit =
      list.find((m) => (m.user?.username || "").toLowerCase() === needle) ||
      list.find((m) => (m.displayName || "").toLowerCase() === needle) ||
      list.find((m) => (m.displayName || "").toLowerCase().includes(needle)) ||
      list[0];
    if (hit?.user) return hit.user;
  }
  throw new BridgeError("user_not_found", `i couldn't find a discord user called "${raw}" in your servers.`);
}

async function sendDm(client, actorId, targetRaw, message) {
  const text = stripMassPings(String(message || "").trim()).slice(0, 1900);
  if (!text) throw new BridgeError("empty_message", "write the message text first.");
  const user = await resolveDmUser(client, actorId, targetRaw);
  try {
    const sent = await user.send({ content: text, allowedMentions: NO_MENTIONS });
    return {
      ok: true,
      to: { id: user.id, username: user.username, name: user.displayName || user.username },
      message_id: sent?.id || null,
      text,
    };
  } catch (err) {
    throw new BridgeError("dm_failed", `i couldn't DM @${user.username}: ${cleanError(err)}. they may have DMs turned off, or share no server with me.`);
  }
}

async function myServers(client, actorId) {
  const guilds = [...client.guilds.cache.values()].slice(0, 50);
  const rows = await Promise.all(
    guilds.map(async (guild) => {
      const member = guild.members.cache.get(actorId) || (await guild.members.fetch(actorId).catch(() => null));
      if (!member) return null;
      return {
        id: guild.id,
        name: guild.name,
        members: guild.memberCount ?? null,
        admin: guild.ownerId === actorId || member.permissions.has(PermissionFlagsBits.Administrator),
      };
    })
  );
  return rows.filter(Boolean).slice(0, 40);
}

async function handleBridge(client, payload) {
  const action = String(payload.action || "").trim();
  const actor = String(payload.actor || "").trim();
  if (!action) throw new BridgeError("no_action", "missing action");
  if (!client.user) throw new BridgeError("bot_offline", "the bot is still starting up.");

  if (action === "ping") {
    return {
      ok: true,
      bot: {
        id: client.user.id,
        username: client.user.username,
        name: client.user.globalName || client.user.username,
        avatar: client.user.displayAvatarURL ? client.user.displayAvatarURL({ size: 128 }) : null,
      },
      servers: client.guilds.cache.size,
      invite_url: botInviteUrl(client),
    };
  }

  if (!/^\d{5,25}$/.test(actor)) throw new BridgeError("no_actor", "no linked discord account was sent.");

  if (action === "dm") return await sendDm(client, actor, payload.target, payload.message);
  if (action === "my_servers") return { ok: true, servers: await myServers(client, actor) };

  if (action === "check") {
    // Look up an invite link (or server name). Works even when the bot is not in that server yet.
    const code = parseInviteCode(payload.invite);
    let invite = null;
    let inviteGuild = null;
    let guild = null;
    if (code) {
      invite = await client.fetchInvite(code, { withCounts: true }).catch((err) => {
        throw new BridgeError("bad_invite", `that invite is not valid or it expired (${cleanError(err)})`);
      });
      inviteGuild = invite.guild || null;
      if (inviteGuild?.id) {
        guild = client.guilds.cache.get(inviteGuild.id) || (await client.guilds.fetch(inviteGuild.id).catch(() => null));
      }
    } else {
      const r = await resolveGuild(client, payload);
      guild = r.guild;
    }
    const serverId = guild?.id || inviteGuild?.id || null;
    const serverName = guild?.name || inviteGuild?.name || "that server";
    if (!guild) {
      return {
        ok: true,
        bot_in_server: false,
        needs_bot: true,
        server: { id: serverId, name: serverName, members: invite?.memberCount ?? null },
        add_bot_url: botInviteUrl(client, serverId),
        message: `i'm not in "${serverName}" yet. open add_bot_url to add me, then ask again.`,
      };
    }
    await ensureReady(guild, client);
    const info = await actorInfo(client, guild, actor);
    return {
      ok: true,
      bot_in_server: true,
      server: serverSummary(guild),
      you: { in_server: info.member, admin: info.admin, owner: info.owner },
      channel_count: guild.channels.cache.size,
      role_count: guild.roles.cache.size,
    };
  }

  // Every other action needs the bot to already be in the server.
  const { guild } = await resolveGuild(client, payload);
  if (!guild) throw new BridgeError("needs_bot", "the bot is not in that server yet.");
  await ensureReady(guild, client);
  const info = await actorInfo(client, guild, actor);
  if (!info.member) {
    throw new BridgeError("not_in_server", `your linked discord account is not a member of "${guild.name}" (or the bot can't see you there).`);
  }

  if (action === "overview") {
    return {
      ok: true,
      server: serverSummary(guild),
      you: { in_server: true, admin: info.admin, owner: info.owner },
      channels: listChannels(guild),
      roles: listRoles(guild),
    };
  }
  if (action === "channels" || action === "roles" || action === "members" || action === "search_members") {
    const limit = Math.min(100, Math.max(1, Math.floor(Number(payload.limit) || 10)));
    if (action === "channels") return { ok: true, server: guild.name, channels: listChannels(guild) };
    if (action === "roles") return { ok: true, server: guild.name, roles: listRoles(guild) };
    return { ok: true, server: guild.name, members: await listMembers(guild, payload.query, Math.min(limit, 50)) };
  }
  if (action === "read_messages") {
    const limit = Math.min(50, Math.max(1, Math.floor(Number(payload.limit) || 15)));
    const out = await readMessages(guild, payload.channel, limit);
    return { ok: true, server: guild.name, ...out };
  }

  // Server changes reuse the bot's own admin agent tools. They need an administrator.
  if (Object.prototype.hasOwnProperty.call(agentTools.TOOL_HANDLERS, action)) {
    if (!info.admin) {
      throw new BridgeError("not_admin", `only a server administrator can do that in "${guild.name}". your linked discord account does not have the Administrator role there.`);
    }
    const args = payload.args && typeof payload.args === "object" ? payload.args : {};
    const result = await agentTools.runTool(action, args, { guild });
    if (!result || !result.ok) throw new BridgeError("discord_error", result?.error || "discord rejected that action");
    return {
      ok: true,
      server: { id: guild.id, name: guild.name },
      summary: result.summary || "done",
      result: String(result.result || result.summary || "done").slice(0, 2000),
    };
  }

  throw new BridgeError("unknown_action", `unknown action "${action}"`);
}

function mountBridge(app, client) {
  app.post("/bridge", express.json({ limit: "128kb" }), async (req, res) => {
    if (!process.env.DISCORD_BRIDGE_SECRET) {
      return res.status(503).json({
        ok: false,
        error: "bridge_not_configured",
        message: "DISCORD_BRIDGE_SECRET is not set on the bot.",
      });
    }
    if (!secretMatches(req)) {
      return res.status(401).json({ ok: false, error: "bad_secret", message: "bridge secret does not match." });
    }
    try {
      const out = await handleBridge(client, req.body && typeof req.body === "object" ? req.body : {});
      return res.json(out && typeof out === "object" ? out : { ok: true, result: out });
    } catch (err) {
      if (err instanceof BridgeError) {
        return res.json({ ok: false, error: err.code, message: err.message });
      }
      console.error("[websiteBridge]", err);
      return res.status(500).json({ ok: false, error: "bridge_error", message: cleanError(err) });
    }
  });
  console.log(`[websiteBridge] mounted ${process.env.DISCORD_BRIDGE_SECRET ? "with" : "WITHOUT"} DISCORD_BRIDGE_SECRET`);
}

module.exports = { mountBridge, handleBridge, parseInviteCode };
