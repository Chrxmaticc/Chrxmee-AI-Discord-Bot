// commands/playlist.js
// Saved music playlists. Playlists are named per Discord user; no IDs/UUIDs
// are shown or asked for. Songs/albums are resolved through the music server,
// and DRM-protected tracks are rejected.

const { SlashCommandBuilder, EmbedBuilder, escapeMarkdown } = require("discord.js");
const music = require("./music");

const COLOR = 0x7c7ce0;
const MAX_PLAYLISTS_PER_USER = 25;
const MAX_PLAYLIST_ITEMS = music.MAX_PLAYLIST_ITEMS || 100;
const MAX_NAME_LENGTH = 50;

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  warn: "<:lowwarning:1559014951975395351>",
  voice: "<:voice:1485005132621152358>",
  queue: "<:inbox:1559008785702457445>",
  loading: "<a:emoji_52:1544845538329895032>",
  on: "<:on:1545571641684135946>",
  off: "<:off:1545571608897265726>",
  search: "<:Compass_Discover_Icon:1526542492494248067>",
  dj: "<:Holographic_owner_crown:1527401510487461969>",
};

const safe = (text, max = 100) => escapeMarkdown(String(text ?? "")).slice(0, max);

function okEmbed(description) {
  return new EmbedBuilder().setColor(COLOR).setDescription(description);
}

function errEmbed(description) {
  return new EmbedBuilder().setColor(0xff0000).setDescription(description);
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function cleanName(raw) {
  return String(raw ?? "").trim().replace(/\s+/g, " ");
}

function playlistKey(userId) {
  return `music_playlists_${userId}`;
}

function loadPlaylists(client, userId) {
  const raw = client?.memory?.get?.(playlistKey(userId));
  if (!Array.isArray(raw)) return [];
  return raw.filter((p) => p && typeof p.name === "string" && Array.isArray(p.items));
}

function savePlaylists(client, userId, list) {
  if (!client?.memory) return;
  if (!list.length) client.memory.delete(playlistKey(userId));
  else client.memory.set(playlistKey(userId), list);
}

function validatePlaylistName(raw) {
  const name = cleanName(raw);
  if (!name) return { error: "give the playlist a name." };
  if (name.length > MAX_NAME_LENGTH) return { error: `playlist names must be ${MAX_NAME_LENGTH} characters or fewer.` };
  if (/[\u0000-\u001f\u007f]/.test(name)) return { error: "that playlist name has characters I can't use." };
  return { ok: true, name };
}

function findOwnPlaylist(client, userId, rawName) {
  const wanted = cleanName(rawName).toLowerCase();
  if (!wanted) return null;
  return loadPlaylists(client, userId).find((p) => p.name.toLowerCase() === wanted) || null;
}

function addPlaylist(client, userId, rawName, isPublic, items, ownerUsername = "") {
  const checked = validatePlaylistName(rawName);
  if (checked.error) return checked;
  const list = loadPlaylists(client, userId);
  if (list.length >= MAX_PLAYLISTS_PER_USER) {
    return { error: `you already have **${MAX_PLAYLISTS_PER_USER}** playlists. delete one first.` };
  }
  if (list.some((p) => p.name.toLowerCase() === checked.name.toLowerCase())) {
    return { error: `you already have a playlist named **${safe(checked.name, MAX_NAME_LENGTH)}**. pick another name.` };
  }
  const now = Date.now();
  const playlist = {
    name: checked.name,
    isPublic: Boolean(isPublic),
    items: Array.isArray(items) ? items.slice(0, MAX_PLAYLIST_ITEMS) : [],
    ownerUsername: String(ownerUsername || ""),
    createdAt: now,
    updatedAt: now,
  };
  list.push(playlist);
  savePlaylists(client, userId, list);
  return { ok: true, playlist };
}

function shuffleArray(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function itemLink(item) {
  const title = safe(item.title || "unknown", 70);
  const uri = String(item.uri || "");
  if (!/^https?:\/\//i.test(uri) || uri.length > 300) return `**${title}**`;
  return `[${title}](${uri.replace(/\)/g, "%29")})`;
}

function itemLabel(item) {
  const author = item.author ? ` by **${safe(item.author, 40)}**` : "";
  return `${itemLink(item)}${author}`;
}

// ── DISCORD USERNAME LOOKUP ──
function usernameMatches(member, wantedLower) {
  const user = member?.user || {};
  const names = [user.username, user.globalName, member.displayName, member.nickname, user.tag]
    .filter(Boolean)
    .map((v) => String(v).toLowerCase());
  return names.includes(wantedLower);
}

function toMemberList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value.values === "function") {
    try {
      return [...value.values()];
    } catch {
      return [];
    }
  }
  return [];
}

async function resolveMemberByUsername(guild, rawInput) {
  const text = String(rawInput ?? "").trim();
  if (!text) return { error: "give me a Discord username." };
  const members = guild?.members;

  const mention = /^<@!?(\d+)>$/.exec(text);
  if (mention) {
    const id = mention[1];
    let member = members?.cache?.get?.(id) || null;
    if (!member && typeof members?.fetch === "function") member = await members.fetch(id).catch(() => null);
    return member && !member.user?.bot
      ? { ok: true, member }
      : { error: "could not find that member in this server." };
  }

  const wanted = text.replace(/^@+/, "").trim().toLowerCase();
  if (!wanted) return { error: "give me a Discord username." };

  let member = null;
  const cache = members?.cache;
  if (cache && typeof cache.find === "function") {
    member = cache.find((m) => m && !m.user?.bot && usernameMatches(m, wanted)) || null;
  }
  if (!member && typeof members?.fetch === "function") {
    try {
      const res = await members.fetch({ query: wanted, limit: 10 });
      member = toMemberList(res).find((m) => m && !m.user?.bot && usernameMatches(m, wanted)) || null;
    } catch {}
  }
  if (!member && typeof members?.search === "function") {
    try {
      const res = await members.search({ query: wanted, limit: 10 });
      member = toMemberList(res).find((m) => m && !m.user?.bot && usernameMatches(m, wanted)) || null;
    } catch {}
  }
  if (!member) {
    return { error: `could not find a member named **${safe(text, 50)}** in this server.` };
  }
  return { ok: true, member };
}

function ownerUsernameOf(member, fallbackUser = null) {
  const user = member?.user || member || fallbackUser || {};
  return String(user.username || member?.displayName || user.globalName || "unknown");
}

async function resolveTarget(interaction, usernameOpt) {
  const raw = String(usernameOpt ?? "").trim();
  if (!raw) {
    return {
      ok: true,
      ownerId: String(interaction.user.id),
      ownerName: ownerUsernameOf(interaction.member, interaction.user),
      isSelf: true,
    };
  }
  const res = await resolveMemberByUsername(interaction.guild, raw);
  if (!res.ok && res.error) return res;
  const ownerId = String(res.member.id || res.member.user?.id || "");
  if (!ownerId) return { error: "could not find that member in this server." };
  return {
    ok: true,
    ownerId,
    ownerName: ownerUsernameOf(res.member),
    isSelf: ownerId === String(interaction.user.id),
  };
}

// Plugin or user can view/play this playlist? Returns playlist + access info.
async function findAccessiblePlaylist(interaction, rawName, usernameOpt = null, opts = {}) {
  const { needEdit = false } = opts;
  const target = await resolveTarget(interaction, usernameOpt);
  if (!target.ok) return target;
  const name = cleanName(rawName);
  const playlist = findOwnPlaylist(interaction.client, target.ownerId, name);
  if (!playlist) {
    return {
      error: `**${safe(target.ownerName, 50)}** has no playlist named **${safe(name, MAX_NAME_LENGTH)}**.`,
    };
  }
  const isOwner = target.ownerId === String(interaction.user.id);
  if (!isOwner && !playlist.isPublic) {
    return {
      error: `**${safe(playlist.name, MAX_NAME_LENGTH)}** is private. only **${safe(target.ownerName, 50)}** can view or play it.`,
    };
  }
  if (needEdit && !isOwner) return { error: "you can only change your own playlists." };
  return {
    ok: true,
    playlist,
    ownerId: target.ownerId,
    ownerName: target.ownerName,
    isOwner,
  };
}

function itemMatchesTrack(item, queueTrack) {
  if (!item || !queueTrack) return false;
  const info = queueTrack.info || {};
  const uri = String(info.uri || "");
  const encoded = String(queueTrack.encoded || "");
  if (encoded && item.encoded && String(item.encoded) === encoded) return true;
  if (uri && item.uri && String(item.uri) === uri) return true;
  return Boolean(item.title && info.title && item.title === info.title && (item.author || "") === (info.author || ""));
}

// Called by the music player when a queued playlist track fails with a DRM error.
function removeDrmTrackFromPlaylist(client, ref, queueTrack) {
  if (!client || !ref || !ref.ownerId || !ref.name) return false;
  const list = loadPlaylists(client, ref.ownerId);
  const playlist = list.find((p) => p.name.toLowerCase() === String(ref.name).toLowerCase());
  if (!playlist) return false;
  const before = playlist.items.length;
  playlist.items = playlist.items.filter((item) => item && !itemMatchesTrack(item, queueTrack));
  if (playlist.items.length === before) return false;
  playlist.updatedAt = Date.now();
  savePlaylists(client, ref.ownerId, list);
  return true;
}

// If an unplayable/DRM item gets replaced by a playable copy from another
// source, keep the playlist entry pointing at the playable copy.
function replacePlaylistItem(client, ref, oldQueueTrack, replacement) {
  if (!client || !ref || !ref.ownerId || !ref.name || !replacement?.encoded) return false;
  const list = loadPlaylists(client, ref.ownerId);
  const playlist = list.find((p) => p.name.toLowerCase() === String(ref.name).toLowerCase());
  if (!playlist) return false;
  const index = playlist.items.findIndex((item) => itemMatchesTrack(item, oldQueueTrack));
  if (index < 0) return false;
  const old = playlist.items[index];
  playlist.items[index] = {
    ...replacement,
    kind: replacement.kind || old.kind || "song",
    addedAt: old.addedAt || Date.now(),
  };
  playlist.updatedAt = Date.now();
  savePlaylists(client, ref.ownerId, list);
  return true;
}

function loadingEdit(interaction, text) {
  return interaction.editReply(`${E.loading} ${text}`).catch(() => {});
}

async function runPlaylist(interaction) {
  const client = interaction.client;
  const guild = interaction.guild;
  const userId = String(interaction.user.id);
  const sub = interaction.options.getSubcommand();

  if (sub === "create") {
    const isPublic = Boolean(interaction.options.getBoolean("public"));
    const result = addPlaylist(
      client,
      userId,
      interaction.options.getString("name"),
      isPublic,
      [],
      ownerUsernameOf(interaction.member, interaction.user)
    );
    if (result.error) return interaction.editReply({ embeds: [errEmbed(`${E.error} ${result.error}`)] });
    const p = result.playlist;
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.success} Playlist Created`)
      .setDescription(
        `${E.queue} **${safe(p.name, MAX_NAME_LENGTH)}** is ready. it is ${p.isPublic ? "**public** — anyone can view and play it" : "**private** — only you can view and play it"}.\n` +
        `add songs or albums with \`/playlist add name:${safe(p.name, MAX_NAME_LENGTH)} query:...\`.`
      )
      .setFooter({ text: "change visibility any time with /playlist visibility" });
    return interaction.editReply({ embeds: [embed] });
  }

  if (sub === "add") {
    const rawName = interaction.options.getString("name");
    const kind = (interaction.options.getString("kind") || "song").toLowerCase();
    const query = String(interaction.options.getString("query") || "").trim();
    const playlist = findOwnPlaylist(client, userId, rawName);
    if (!playlist) {
      return interaction.editReply({
        embeds: [errEmbed(`${E.error} you have no playlist named **${safe(cleanName(rawName), MAX_NAME_LENGTH)}**. create it first with \`/playlist create\`.`)],
      });
    }
    if (playlist.items.length >= MAX_PLAYLIST_ITEMS) {
      return interaction.editReply({
        embeds: [errEmbed(`${E.error} **${safe(playlist.name, MAX_NAME_LENGTH)}** is full (${MAX_PLAYLIST_ITEMS} songs max).`)],
      });
    }
    await loadingEdit(interaction, kind === "album" ? "finding that album..." : "finding that song...");
    const resolved = await music.resolvePlaylistItems(client, kind === "album" ? "album" : "song", query);
    if (!resolved.ok) {
      return interaction.editReply({ embeds: [errEmbed(`${E.error} ${resolved.error || "could not add that."}`)] });
    }

    // Reload in case another add finished while the search was running.
    const freshList = loadPlaylists(client, userId);
    const fresh = freshList.find((p) => p.name.toLowerCase() === playlist.name.toLowerCase());
    if (!fresh) {
      return interaction.editReply({ embeds: [errEmbed(`${E.error} that playlist was deleted while I was looking up songs.`)] });
    }
    const room = Math.max(0, MAX_PLAYLIST_ITEMS - fresh.items.length);
    const incoming = (resolved.items || []).filter((it) => it && it.encoded && it.drm !== true);
    const accepted = incoming.slice(0, room);
    if (!accepted.length) {
      return interaction.editReply({
        embeds: [errorEmbedForFullOrDrm(fresh, resolved)],
      });
    }
    fresh.items.push(...accepted);
    fresh.updatedAt = Date.now();
    savePlaylists(client, userId, freshList);

    const notes = [];
    if (resolved.drmSkipped) notes.push(`${resolved.drmSkipped} DRM-protected song(s) skipped`);
    if (resolved.missing) notes.push(`${resolved.missing} song(s) could not be found or played and were skipped`);
    if (resolved.truncated || incoming.length > accepted.length) notes.push(`playlist is capped at ${MAX_PLAYLIST_ITEMS} songs`);

    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(kind === "album" ? `${E.queue} Album Added` : `${E.queue} Song Added`);
    if (kind === "album") {
      const namePart = resolved.albumName ? ` from **${safe(resolved.albumName, 80)}**` : "";
      const preview = accepted.slice(0, 5).map((it, i) => `**${i + 1}.** ${itemLabel(it)}`).join("\n");
      const more = accepted.length > 5 ? `\n-# …and ${accepted.length - 5} more` : "";
      embed.setDescription(
        `added **${accepted.length}** song(s)${namePart} to **${safe(fresh.name, MAX_NAME_LENGTH)}** ` +
        `(${fresh.items.length}/${MAX_PLAYLIST_ITEMS}).\n\n${preview}${more}`
      );
    } else {
      embed.setDescription(
        `added ${itemLabel(accepted[0])} to **${safe(fresh.name, MAX_NAME_LENGTH)}** (${fresh.items.length}/${MAX_PLAYLIST_ITEMS}).`
      );
    }
    if (notes.length) embed.addFields({ name: "Notes", value: `${E.warn} ${notes.join("\n")}`, inline: false });
    embed.setFooter({ text: fresh.isPublic ? "public playlist" : "private playlist" });
    return interaction.editReply({ embeds: [embed] });
  }

  if (sub === "save-queue") {
    const isPublic = Boolean(interaction.options.getBoolean("public"));
    const snap = music.snapshotQueueForPlaylist(interaction.guildId);
    if (!snap.items.length) {
      return interaction.editReply({ embeds: [errEmbed(`${E.error} the queue is empty. play something first.`)] });
    }
    const result = addPlaylist(
      client,
      userId,
      interaction.options.getString("name"),
      isPublic,
      snap.items,
      ownerUsernameOf(interaction.member, interaction.user)
    );
    if (result.error) return interaction.editReply({ embeds: [errEmbed(`${E.error} ${result.error}`)] });
    const p = result.playlist;
    const notes = [];
    if (snap.skippedDrm) notes.push(`${snap.skippedDrm} DRM-protected track(s) skipped`);
    if (snap.total > p.items.length + snap.skippedDrm) notes.push(`saved the first ${MAX_PLAYLIST_ITEMS} songs`);
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.success} Queue Saved as Playlist`)
      .setDescription(
        `saved **${p.items.length}** song(s) into **${safe(p.name, MAX_NAME_LENGTH)}** (${p.isPublic ? "public" : "private"}).\n` +
        `play it with \`/playlist play name:${safe(p.name, MAX_NAME_LENGTH)}\`.`
      );
    if (notes.length) embed.addFields({ name: "Notes", value: `${E.warn} ${notes.join(" · ")}`, inline: false });
    return interaction.editReply({ embeds: [embed] });
  }

  if (sub === "play") {
    const rawName = interaction.options.getString("name");
    const usernameOpt = interaction.options.getString("user");
    const shuffle = Boolean(interaction.options.getBoolean("shuffle"));
    const found = await findAccessiblePlaylist(interaction, rawName, usernameOpt);
    if (!found.ok) return interaction.editReply({ embeds: [errEmbed(`${E.error} ${found.error}`)] });
    const playlist = found.playlist;
    const allItems = Array.isArray(playlist.items) ? playlist.items : [];
    const playable = allItems.filter((it) => it && it.encoded && it.drm !== true);
    const skipped = allItems.length - playable.length;
    if (!playable.length) {
      return interaction.editReply({
        embeds: [errEmbed(`${E.error} **${safe(playlist.name, MAX_NAME_LENGTH)}** is empty. add some songs or albums first.`)],
      });
    }
    if (!interaction.member?.voice?.channel) {
      return interaction.editReply({ embeds: [errEmbed(`${E.error} you must be in a voice channel.`)] });
    }
    await loadingEdit(interaction, `queueing **${safe(playlist.name, MAX_NAME_LENGTH)}**...`);

    const ordered = shuffle ? shuffleArray(playable) : playable;
    const ref = { ownerId: found.ownerId, name: playlist.name, guildId: String(interaction.guildId) };
    const tracks = ordered.map((it) => music.queueTrackFromItem(it, ref));
    const queued = await music.enqueueTracksForInteraction(interaction, tracks, { textChannel: interaction.channel });
    if (!queued.ok) return interaction.editReply({ embeds: [errEmbed(queued.message)] });

    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.voice} Playlist Queued`)
      .setDescription(
        `queued **${queued.added}** song(s) from **${safe(playlist.name, MAX_NAME_LENGTH)}** by **${safe(found.ownerName, 50)}**` +
        `${shuffle ? " in shuffle order" : ""}.`
      )
      .addFields(
        { name: "Visibility", value: playlist.isPublic ? `${E.on} public` : `${E.off} private`, inline: true },
        { name: "Queue", value: `${E.queue} ${queued.queueLength} song(s)`, inline: true }
      )
      .setFooter({ text: queued.started ? "playback started" : "added to the end of the queue" });
    if (skipped) embed.addFields({ name: "Skipped", value: `${E.warn} ${skipped} blocked song(s) skipped`, inline: false });
    return interaction.editReply({ content: queued.warning || undefined, embeds: [embed] });
  }

  if (sub === "view") {
    const rawName = interaction.options.getString("name");
    const usernameOpt = interaction.options.getString("user");
    const found = await findAccessiblePlaylist(interaction, rawName, usernameOpt);
    if (!found.ok) return interaction.editReply({ embeds: [errEmbed(`${E.error} ${found.error}`)] });
    const p = found.playlist;
    const items = Array.isArray(p.items) ? p.items : [];
    const totalMs = items.reduce((sum, it) => sum + (Number(it.length) || 0), 0);
    const lines = [];
    let used = 0;
    for (const [idx, it] of items.slice(0, 25).entries()) {
      const len = it.length ? ` · ${formatDuration(it.length)}` : "";
      const line = `**${idx + 1}.** ${itemLabel(it)}${len}`;
      if (used + line.length > 3200) break;
      lines.push(line);
      used += line.length + 1;
    }
    const shown = lines.length;
    const more = items.length > shown ? `\n-# …and ${items.length - shown} more` : "";
    const desc = items.length ? lines.join("\n") + more : "-# empty. add songs or albums with `/playlist add`.";
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.queue} ${safe(p.name, MAX_NAME_LENGTH)}`)
      .setDescription(desc)
      .addFields(
        { name: "Owner", value: `@${safe(found.ownerName, 40)}`, inline: true },
        { name: "Visibility", value: p.isPublic ? `${E.on} public` : `${E.off} private`, inline: true },
        { name: "Songs", value: `${E.queue} ${items.length}/${MAX_PLAYLIST_ITEMS}${items.length ? ` · ${formatDuration(totalMs)}` : ""}`, inline: true }
      )
      .setFooter({
        text: `play with /playlist play name:${p.name}${found.isOwner ? "" : ` user:${found.ownerName}`}`.slice(0, 2048),
      });
    return interaction.editReply({ embeds: [embed] });
  }

  if (sub === "list") {
    const usernameOpt = interaction.options.getString("user");
    const target = await resolveTarget(interaction, usernameOpt);
    if (!target.ok) return interaction.editReply({ embeds: [errEmbed(`${E.error} ${target.error}`)] });
    const all = loadPlaylists(client, target.ownerId);
    const visible = target.isSelf ? all : all.filter((p) => p.isPublic);
    const lines = visible.map((p) => {
      const lock = p.isPublic ? `${E.on} public` : `${E.off} private`;
      return `${lock} · **${safe(p.name, MAX_NAME_LENGTH)}** · ${p.items.length} song(s)`;
    });
    const emptyText = target.isSelf
      ? "you have no playlists yet. make one with `/playlist create`."
      : `**${safe(target.ownerName, 50)}** has no public playlists.`;
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.queue} Playlists by @${safe(target.ownerName, 50)}`)
      .setDescription(lines.length ? lines.join("\n") : emptyText)
      .setFooter({ text: target.isSelf ? "your playlists (private ones are only visible to you)" : "showing public playlists only" });
    return interaction.editReply({ embeds: [embed] });
  }

  if (sub === "remove") {
    const rawName = interaction.options.getString("name");
    const pos = interaction.options.getInteger("position");
    const playlist = findOwnPlaylist(client, userId, rawName);
    if (!playlist) {
      return interaction.editReply({ embeds: [errEmbed(`${E.error} you have no playlist named **${safe(cleanName(rawName), MAX_NAME_LENGTH)}**.`)] });
    }
    if (pos < 1 || pos > playlist.items.length) {
      return interaction.editReply({ embeds: [errEmbed(`${E.error} that playlist only has **${playlist.items.length}** song(s).`)] });
    }
    const list = loadPlaylists(client, userId);
    const fresh = list.find((p) => p.name.toLowerCase() === playlist.name.toLowerCase());
    const [removed] = fresh.items.splice(pos - 1, 1);
    fresh.updatedAt = Date.now();
    savePlaylists(client, userId, list);
    return interaction.editReply({
      embeds: [okEmbed(`${E.off} removed **${safe(removed?.title || "that song", 60)}** from **${safe(fresh.name, MAX_NAME_LENGTH)}**. ${fresh.items.length} song(s) left.`)],
    });
  }

  if (sub === "visibility") {
    const rawName = interaction.options.getString("name");
    const isPublic = Boolean(interaction.options.getBoolean("public"));
    const playlist = findOwnPlaylist(client, userId, rawName);
    if (!playlist) {
      return interaction.editReply({ embeds: [errEmbed(`${E.error} you have no playlist named **${safe(cleanName(rawName), MAX_NAME_LENGTH)}**.`)] });
    }
    const list = loadPlaylists(client, userId);
    const fresh = list.find((p) => p.name.toLowerCase() === playlist.name.toLowerCase());
    fresh.isPublic = isPublic;
    fresh.updatedAt = Date.now();
    savePlaylists(client, userId, list);
    return interaction.editReply({
      embeds: [okEmbed(
        `${isPublic ? E.on : E.off} **${safe(fresh.name, MAX_NAME_LENGTH)}** is now **${isPublic ? "public" : "private"}**. ` +
        (isPublic ? "anyone can view and play it by using your username." : "only you can view and play it.")
      )],
    });
  }

  if (sub === "delete") {
    const rawName = interaction.options.getString("name");
    const playlist = findOwnPlaylist(client, userId, rawName);
    if (!playlist) {
      return interaction.editReply({ embeds: [errEmbed(`${E.error} you have no playlist named **${safe(cleanName(rawName), MAX_NAME_LENGTH)}**.`)] });
    }
    const list = loadPlaylists(client, userId).filter((p) => p.name.toLowerCase() !== playlist.name.toLowerCase());
    savePlaylists(client, userId, list);
    return interaction.editReply({
      embeds: [okEmbed(`${E.off} deleted playlist **${safe(playlist.name, MAX_NAME_LENGTH)}**.`)],
    });
  }

  return interaction.editReply({ embeds: [errEmbed(`${E.error} unknown subcommand.`)] });
}

function errorEmbedForFullOrDrm(playlist, resolved) {
  if (playlist.items.length >= MAX_PLAYLIST_ITEMS) {
    return errEmbed(`${E.error} **${safe(playlist.name, MAX_NAME_LENGTH)}** is full (${MAX_PLAYLIST_ITEMS} songs max).`);
  }
  if (resolved.drm) {
    return errEmbed(`${E.error} ${resolved.error || "DRM-protected tracks cannot be added to playlists."}`);
  }
  if (Array.isArray(resolved.blocked) && resolved.blocked.length) {
    const names = resolved.blocked.slice(0, 3).map((b) => `**${safe(b.title || "unknown", 50)}**`).join(", ");
    return errEmbed(`${E.error} DRM-protected or unplayable tracks cannot be added to playlists${names ? `: ${names}` : ""}.`);
  }
  return errEmbed(`${E.error} ${resolved.error || "could not add that to the playlist."}`);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("playlist")
    .setDescription("make and play saved playlists by name")
    .addSubcommand((s) =>
      s.setName("create").setDescription("create a new playlist")
        .addStringOption((o) => o.setName("name").setDescription("playlist name (like an album name)").setRequired(true).setMaxLength(MAX_NAME_LENGTH))
        .addBooleanOption((o) => o.setName("public").setDescription("true = anyone can view and play it (default: private)").setRequired(false))
    )
    .addSubcommand((s) =>
      s.setName("add").setDescription("add a song or a full album to your playlist")
        .addStringOption((o) => o.setName("name").setDescription("your playlist name").setRequired(true).setMaxLength(MAX_NAME_LENGTH).setAutocomplete(true))
        .addStringOption((o) => o.setName("query").setDescription("song name/link, or album name/link").setRequired(true))
        .addStringOption((o) => o.setName("kind").setDescription("song or album (default: song)").setRequired(false)
          .addChoices(
            { name: "Song", value: "song" },
            { name: "Album", value: "album" }
          ))
    )
    .addSubcommand((s) =>
      s.setName("play").setDescription("queue a playlist as the music queue")
        .addStringOption((o) => o.setName("name").setDescription("playlist name").setRequired(true).setMaxLength(MAX_NAME_LENGTH).setAutocomplete(true))
        .addStringOption((o) => o.setName("user").setDescription("Discord username of the playlist owner (default: you)").setRequired(false).setMaxLength(100).setAutocomplete(true))
        .addBooleanOption((o) => o.setName("shuffle").setDescription("shuffle the playlist before queueing").setRequired(false))
    )
    .addSubcommand((s) =>
      s.setName("view").setDescription("see the songs in a playlist")
        .addStringOption((o) => o.setName("name").setDescription("playlist name").setRequired(true).setMaxLength(MAX_NAME_LENGTH).setAutocomplete(true))
        .addStringOption((o) => o.setName("user").setDescription("Discord username of the playlist owner (default: you)").setRequired(false).setMaxLength(100).setAutocomplete(true))
    )
    .addSubcommand((s) =>
      s.setName("list").setDescription("list playlists by a Discord username")
        .addStringOption((o) => o.setName("user").setDescription("Discord username (default: you; other users show public playlists)").setRequired(false).setMaxLength(100).setAutocomplete(true))
    )
    .addSubcommand((s) =>
      s.setName("remove").setDescription("remove a song from your playlist")
        .addStringOption((o) => o.setName("name").setDescription("your playlist name").setRequired(true).setMaxLength(MAX_NAME_LENGTH).setAutocomplete(true))
        .addIntegerOption((o) => o.setName("position").setDescription("song number from /playlist view").setRequired(true).setMinValue(1).setMaxValue(MAX_PLAYLIST_ITEMS))
    )
    .addSubcommand((s) =>
      s.setName("visibility").setDescription("make your playlist public or private")
        .addStringOption((o) => o.setName("name").setDescription("your playlist name").setRequired(true).setMaxLength(MAX_NAME_LENGTH).setAutocomplete(true))
        .addBooleanOption((o) => o.setName("public").setDescription("true = anyone can view and play it, false = only you").setRequired(true))
    )
    .addSubcommand((s) =>
      s.setName("delete").setDescription("delete your playlist")
        .addStringOption((o) => o.setName("name").setDescription("your playlist name").setRequired(true).setMaxLength(MAX_NAME_LENGTH).setAutocomplete(true))
    )
    .addSubcommand((s) =>
      s.setName("save-queue").setDescription("save the current music queue as a playlist")
        .addStringOption((o) => o.setName("name").setDescription("name for the new playlist").setRequired(true).setMaxLength(MAX_NAME_LENGTH))
        .addBooleanOption((o) => o.setName("public").setDescription("true = anyone can view and play it (default: private)").setRequired(false))
    ),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value || "").trim().toLowerCase().replace(/^@+/, "");
    if (focused.name === "name") {
      const list = loadPlaylists(interaction.client, interaction.user.id);
      const choices = list
        .filter((p) => !query || p.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map((p) => ({
          name: `${p.isPublic ? "public" : "private"} · ${p.name} · ${p.items.length} song(s)`.slice(0, 100),
          value: p.name.slice(0, 100),
        }));
      return interaction.respond(choices).catch(() => {});
    }
    if (focused.name === "user") {
      const cache = interaction.guild?.members?.cache;
      const choices = [];
      if (cache && typeof cache.values === "function") {
        for (const member of cache.values()) {
          const user = member?.user;
          if (!user || user.bot) continue;
          const username = String(user.username || "");
          const display = String(member.displayName || "");
          if (!username) continue;
          if (query && !username.toLowerCase().includes(query) && !display.toLowerCase().includes(query)) continue;
          const label = display && display !== username ? `${username} (${display})` : username;
          choices.push({ name: label.slice(0, 100), value: username.slice(0, 100) });
          if (choices.length >= 25) break;
        }
      }
      return interaction.respond(choices).catch(() => {});
    }
    return interaction.respond([]).catch(() => {});
  },

  async execute(interaction) {
    try {
      if (!interaction.guild || !interaction.guildId) {
        return interaction.reply({ content: `${E.error} playlists only work in a server.`, flags: 64 }).catch(() => {});
      }
      await interaction.deferReply();
      await runPlaylist(interaction);
    } catch (err) {
      console.error("[playlist] command failed:", err?.message || err);
      const msg = `${E.error} something went wrong: ${safe(err?.message || err, 180)}`;
      if (interaction.deferred || interaction.replied) await interaction.editReply({ embeds: [errEmbed(msg)] }).catch(() => {});
      else await interaction.reply({ content: msg, flags: 64 }).catch(() => {});
    }
  },

  // Shared with music.js and tests.
  loadPlaylists,
  savePlaylists,
  addPlaylist,
  findOwnPlaylist,
  resolveMemberByUsername,
  removeDrmTrackFromPlaylist,
  replacePlaylistItem,
  MAX_PLAYLISTS_PER_USER,
  MAX_PLAYLIST_ITEMS,
};
