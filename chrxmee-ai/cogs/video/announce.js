/* cogs/video/announce.js — build and send the release post */
const { EmbedBuilder, MessageFlags } = require("discord.js");
const { PLATFORMS } = require("./feed");

const DEFAULT_MESSAGE = "new video just dropped on **{platform}**! go watch it \u{1F440}\n{url}";

const PLACEHOLDER_LIST = [
  ["{title}", "video title"],
  ["{url}", "video link"],
  ["{id}", "video id from the source"],
  ["{platform}", "youtube, twitch, tiktok, custom... (pretty name)"],
  ["{account}", "the account or handle you linked"],
  ["{author}", "author from the feed (falls back to the account)"],
  ["{published}", "publish date and time in UTC"],
  ["{date}", "publish date (YYYY-MM-DD)"],
  ["{time}", "publish time (HH:MM UTC)"],
  ["{description}", "video description from the feed"],
  ["{guild}", "server name"],
  ["{channel}", "target channel mention"],
  ["{owner}", "mention of the person who added the feed"],
];

function formatPublished(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)} UTC`;
}

function render(template, ctx) {
  return String(template ?? "").replace(
    /\{(title|url|id|platform|account|author|published|date|time|description|guild|channel|owner)\}/gi,
    (whole, key) => {
      const value = ctx[key.toLowerCase()];
      return value === undefined || value === null ? "" : String(value);
    }
  )
    // Drop unknown {placeholders} so a typo never shows up in a real post.
    .replace(/\{[a-z0-9_]{1,24}\}/gi, "");
}

function buildContext(item, feed, guild) {
  const platformLabel = PLATFORMS[feed.platform]?.label || feed.platform || "video";
  const date = item.published ? new Date(item.published) : null;
  const validDate = date && !Number.isNaN(date.getTime()) ? date : null;
  return {
    title: item.title || "new video",
    url: item.url || "",
    id: item.id || "",
    platform: platformLabel,
    account: feed.account || "",
    author: item.author || feed.account || "",
    published: formatPublished(item.published),
    date: validDate ? validDate.toISOString().slice(0, 10) : "",
    time: validDate ? `${validDate.toISOString().slice(11, 16)} UTC` : "",
    description: item.description || "",
    guild: guild?.name || "",
    channel: feed.channelId ? `<#${feed.channelId}>` : "",
    owner: feed.ownerId ? `<@${feed.ownerId}>` : "",
  };
}

function buildPayload(feed, item, guild, defaults = {}, opts = {}) {
  const ctx = buildContext(item, feed, guild);
  const template = feed.message || defaults?.message || DEFAULT_MESSAGE;
  const useEmbed = feed.useEmbed !== false;
  const color = feed.color || defaults?.color || "7c7ce0";
  const showPictures = feed.thumbnail !== false && Boolean(item.thumbnail);
  const footerTemplate = feed.footer || defaults?.footer || "";

  let body = render(template, ctx).trim() || ctx.title;

  const pings = [];
  const allowedMentions = { parse: [], roles: [], users: [], repliedUser: false };
  if (feed.pingEveryone) {
    pings.push("@everyone");
    allowedMentions.parse.push("everyone");
  }
  if (feed.pingRole) {
    pings.push(`<@&${feed.pingRole}>`);
    allowedMentions.roles.push(String(feed.pingRole));
  }
  if (feed.pingOwner && feed.ownerId) {
    pings.push(`<@${feed.ownerId}>`);
    allowedMentions.users.push(String(feed.ownerId));
  }

  const payload = {
    allowedMentions,
    embeds: [],
  };

  const prefix = pings.join(" ");
  let footer = render(footerTemplate, ctx).trim();
  if (!footer) {
    const platformLabel = PLATFORMS[feed.platform]?.label || feed.platform || "video";
    footer = [platformLabel, feed.account].filter(Boolean).join(" \u2022 ");
  }
  if (opts.test) footer = footer ? `${footer} \u2022 test post` : "test post";

  if (useEmbed) {
    const parsedColor = parseInt(color, 16);
    const embed = new EmbedBuilder()
      .setColor(Number.isFinite(parsedColor) ? parsedColor : 0x7c7ce0)
      .setDescription(body.slice(0, 4000));
    if (item.title) embed.setTitle(String(item.title).slice(0, 250));
    if (item.url) embed.setURL(item.url);
    if (showPictures) embed.setImage(item.thumbnail);
    if (footer) embed.setFooter({ text: footer.slice(0, 200) });
    if (item.published) {
      const when = new Date(item.published);
      if (!Number.isNaN(when.getTime())) embed.setTimestamp(when);
    }
    payload.embeds.push(embed);
    if (prefix) payload.content = prefix;
  } else {
    if (ctx.url && !body.includes(ctx.url)) body = `${body}\n${ctx.url}`;
    payload.content = [prefix, body].filter(Boolean).join(" ");
  }

  if (feed.silent) payload.flags = MessageFlags.SuppressNotifications;
  return payload;
}

const PERMISSION_NAMES = {
  ViewChannel: "View Channel",
  SendMessages: "Send Messages",
  EmbedLinks: "Embed Links",
};

/** Find the target channel and name the permissions the bot is missing. */
async function resolveTargetChannel(client, feed) {
  if (!feed.channelId) {
    throw new Error("no target channel is set. use /video edit id:<feed id> channel:#channel");
  }

  const channel = await client.channels.fetch(String(feed.channelId)).catch(() => null);
  if (!channel) {
    throw new Error(
      `the target channel <#${feed.channelId}> is gone or I cannot see it. set a new one with /video edit id:<feed id> channel:#channel`
    );
  }
  if (!channel.isTextBased?.()) throw new Error("the target channel is not a text channel");

  const me = channel.guild?.members?.me;
  if (me && channel.permissionsFor) {
    const needed = ["ViewChannel", "SendMessages"];
    if (feed.useEmbed !== false) needed.push("EmbedLinks");
    const perms = channel.permissionsFor(me);
    const missing = needed.filter((flag) => !perms?.has(flag));
    if (missing.length) {
      throw new Error(
        `I am missing ${missing.map((f) => PERMISSION_NAMES[f] || f).join(", ")} in <#${feed.channelId}>. give me those permissions, then run /video check.`
      );
    }
  }

  return channel;
}

async function sendAnnouncement(client, feed, item, defaults = {}, opts = {}) {
  const guild = feed.guildId ? client.guilds.cache.get(String(feed.guildId)) : null;
  const payload = buildPayload(feed, item, guild, defaults, opts);
  let channelMessage = null;
  let dmMessage = null;
  const errors = [];

  if (feed.channelId) {
    try {
      const channel = await resolveTargetChannel(client, feed);
      channelMessage = await channel.send(payload);
    } catch (err) {
      errors.push(`channel: ${err.message}`);
    }
  }

  if (feed.dmOwner && feed.ownerId) {
    try {
      const user = await client.users.fetch(String(feed.ownerId));
      dmMessage = await user.send(payload);
    } catch (err) {
      errors.push(`dm: ${err.message}`);
    }
  }

  if (!channelMessage && !dmMessage) {
    throw new Error(errors[0] || "no channel or DM target is set");
  }
  return { channelMessage, dmMessage, errors };
}

function sampleItem(feed) {
  const label = PLATFORMS[feed.platform]?.label || "video";
  const accountIsUrl = /^https?:\/\//i.test(feed.account || "");
  const url = accountIsUrl ? feed.account : "https://example.com/watch/my-new-video";
  return {
    id: "sample",
    title: `my new ${label} video`,
    url,
    published: new Date().toISOString(),
    author: feed.account || "me",
    description: "this is a sample post from /video preview.",
    thumbnail: null,
  };
}

module.exports = {
  DEFAULT_MESSAGE,
  PLACEHOLDER_LIST,
  formatPublished,
  render,
  buildContext,
  buildPayload,
  resolveTargetChannel,
  sendAnnouncement,
  sampleItem,
};
