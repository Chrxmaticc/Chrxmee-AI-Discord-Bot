const {
  SlashCommandBuilder,
  EmbedBuilder,
  PermissionFlagsBits,
  MessageFlags,
  ChannelType,
} = require("discord.js");

const store = require("../cogs/video/store");
const { PLATFORMS, resolveSource, parseColor } = require("../cogs/video/feed");
const {
  DEFAULT_MESSAGE,
  PLACEHOLDER_LIST,
  buildPayload,
  resolveTargetChannel,
  sendAnnouncement,
  sampleItem,
} = require("../cogs/video/announce");
const { checkFeed } = require("../cogs/video/checker");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  settings: "<:Settings:1525601248278216725>",
  channel: "<:Channel:1531901854361849929>",
  link: "<:Link:1525603398341103806>",
  timer: "<:Timer:1559004828733018203>",
  filter: "<:Filter:1560402991985729662>",
  off: "<:off:1545571608897265726>",
  on: "<:on:1545571641684135946>",
  angry: "<:angry_cry:1526029511882440744>",
  ai2: "<:Chrxmaticc_AI:1480094799292928132>",
};

const COLOR = 0x7c7ce0;
const MAX_FEEDS_PER_GUILD = 30;
const MAX_FEEDS_PER_USER = 10;
const TEST_COOLDOWN_MS = 30_000;

const testCooldown = new Map();

const PLATFORM_CHOICES = Object.entries(PLATFORMS).map(([value, p]) => ({
  name: p.label,
  value,
}));

function platformLabel(key) {
  return PLATFORMS[key]?.label || key || "custom";
}

function canManageGuild(interaction) {
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}

function canManageFeed(interaction, feed) {
  if (canManageGuild(interaction)) return true;
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) return true;
  return Boolean(feed?.ownerId && feed.ownerId === interaction.user.id);
}

function colorOf(value) {
  const hex = parseColor(value);
  return hex ? parseInt(hex, 16) : COLOR;
}

function when(ms) {
  if (!ms) return "never";
  return `<t:${Math.floor(ms / 1000)}:R>`;
}

function clip(text, max = 150) {
  const raw = String(text ?? "");
  return raw.length > max ? `${raw.slice(0, max - 1)}...` : raw;
}

async function sendEmbed(interaction, embed) {
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply({ embeds: [embed] }).catch(() => {});
  }
  return interaction.reply({ embeds: [embed] }).catch(() => {});
}

function fail(interaction, text) {
  return sendEmbed(
    interaction,
    new EmbedBuilder().setColor(0xff4d4d).setTitle(`${E.error} nope`).setDescription(text)
  );
}

function feedEmbed(feed, guild) {
  const message = feed.message || DEFAULT_MESSAGE;
  const pings = [
    feed.pingEveryone ? "@everyone" : null,
    feed.pingRole ? `<@&${feed.pingRole}>` : null,
    feed.pingOwner ? "owner" : null,
  ].filter(Boolean);

  const embed = new EmbedBuilder()
    .setColor(colorOf(feed.color))
    .setTitle(`${E.link} feed #${feed.id} \u2022 ${platformLabel(feed.platform)}`)
    .addFields(
      {
        name: "account / source",
        value: [
          feed.account ? `account: \`${clip(feed.account, 90)}\`` : null,
          `source: \`${clip(feed.feedUrl, 120)}\``,
          feed.matchText ? `link filter: \`${clip(feed.matchText, 80)}\`` : null,
        ]
          .filter(Boolean)
          .join("\n"),
      },
      {
        name: "channel",
        value: feed.channelId ? `<#${feed.channelId}>` : "not set",
        inline: true,
      },
      {
        name: "status",
        value: feed.enabled ? `${E.on} on` : `${E.off} paused`,
        inline: true,
      },
      {
        name: "style",
        value: `${feed.useEmbed ? "embed" : "plain text"} \u2022 ${feed.silent ? "silent" : "normal"} \u2022 ${feed.thumbnail ? "picture on" : "no picture"}`,
        inline: true,
      },
      {
        name: "message",
        value: `\`\`\`\n${clip(message, 300)}\n\`\`\``,
      },
      {
        name: "pings / filters",
        value: [
          pings.length ? `pings: ${pings.join(", ")}` : "pings: none",
          feed.keyword ? `only titles with: \`${feed.keyword}\`` : null,
          feed.ignoreShorts ? "shorts/reels skipped" : null,
          feed.dmOwner ? "also DM the owner" : null,
        ]
          .filter(Boolean)
          .join("\n"),
      },
      {
        name: "check every",
        value: `${feed.intervalMinutes} min \u2022 last check ${when(feed.lastChecked)}`,
        inline: true,
      },
      {
        name: "last video",
        value: feed.lastVideo?.title
          ? `[${clip(feed.lastVideo.title, 60)}](${feed.lastVideo.url})`
          : "none seen yet",
        inline: true,
      },
      {
        name: "owner",
        value: feed.ownerId ? `<@${feed.ownerId}>` : "unknown",
        inline: true,
      }
    )
    .setFooter({
      text: `${guild?.name || "server"} \u2022 /video edit ${feed.id} to change anything`,
    });
  return embed;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("video")
    .setDescription("post a message in a channel when your video releases anywhere")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("watch an account and post when it releases a video")
        .addStringOption((opt) =>
          opt
            .setName("platform")
            .setDescription("where the videos come from")
            .setRequired(true)
            .addChoices(...PLATFORM_CHOICES)
        )
        .addStringOption((opt) =>
          opt
            .setName("account")
            .setDescription("@handle, username, channel id or page URL")
            .setRequired(true)
        )
        .addChannelOption((opt) =>
          opt
            .setName("channel")
            .setDescription("channel for the release message (uses server default if empty)")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
        .addStringOption((opt) =>
          opt
            .setName("message")
            .setDescription("custom message. placeholders: {title} {url} {platform} {account} {date}")
            .setMaxLength(1900)
        )
        .addStringOption((opt) =>
          opt
            .setName("feed_url")
            .setDescription("direct RSS/Atom/page URL (best for Twitch, Kick, TikTok mirrors)")
        )
        .addStringOption((opt) =>
          opt
            .setName("match")
            .setDescription("page mode: only links containing this text. comma = many")
        )
        .addBooleanOption((opt) =>
          opt.setName("embed").setDescription("post as an embed instead of plain text")
        )
        .addStringOption((opt) =>
          opt.setName("color").setDescription("embed color as hex, like 7c7ce0")
        )
        .addRoleOption((opt) => opt.setName("ping_role").setDescription("role to ping on release"))
        .addBooleanOption((opt) =>
          opt.setName("ping_everyone").setDescription("ping @everyone on release (needs permission)")
        )
        .addBooleanOption((opt) =>
          opt.setName("ping_owner").setDescription("ping the account owner on release")
        )
        .addBooleanOption((opt) =>
          opt.setName("thumbnail").setDescription("show the video picture in the embed")
        )
        .addStringOption((opt) =>
          opt.setName("footer").setDescription("custom embed footer (placeholders work here too)")
        )
        .addStringOption((opt) =>
          opt
            .setName("keyword")
            .setDescription("only post videos whose title/description contains this word")
        )
        .addBooleanOption((opt) =>
          opt.setName("ignore_shorts").setDescription("skip YouTube shorts / short clips")
        )
        .addBooleanOption((opt) => opt.setName("dm").setDescription("also DM the owner the release"))
        .addBooleanOption((opt) => opt.setName("silent").setDescription("post without a notification"))
        .addIntegerOption((opt) =>
          opt
            .setName("interval")
            .setDescription("check every X minutes (5-1440, default 10)")
            .setMinValue(5)
            .setMaxValue(1440)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("edit")
        .setDescription("change any part of a release feed")
        .addIntegerOption((opt) =>
          opt.setName("id").setDescription("feed id from /video list").setRequired(true)
        )
        .addStringOption((opt) =>
          opt
            .setName("platform")
            .setDescription("new platform")
            .addChoices(...PLATFORM_CHOICES)
        )
        .addStringOption((opt) => opt.setName("account").setDescription("new handle or page URL"))
        .addStringOption((opt) => opt.setName("feed_url").setDescription("new direct feed/page URL"))
        .addStringOption((opt) => opt.setName("match").setDescription("new page link filter"))
        .addChannelOption((opt) =>
          opt
            .setName("channel")
            .setDescription("new target channel")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
        .addStringOption((opt) =>
          opt
            .setName("message")
            .setDescription("new message template")
            .setMaxLength(1900)
        )
        .addBooleanOption((opt) => opt.setName("embed").setDescription("embed or plain text"))
        .addStringOption((opt) => opt.setName("color").setDescription("new hex color, like 7c7ce0"))
        .addRoleOption((opt) => opt.setName("ping_role").setDescription("role to ping"))
        .addBooleanOption((opt) => opt.setName("ping_everyone").setDescription("ping @everyone"))
        .addBooleanOption((opt) => opt.setName("ping_owner").setDescription("ping the owner"))
        .addBooleanOption((opt) => opt.setName("thumbnail").setDescription("show the video picture"))
        .addStringOption((opt) => opt.setName("footer").setDescription("new embed footer"))
        .addStringOption((opt) => opt.setName("keyword").setDescription("title keyword filter"))
        .addBooleanOption((opt) => opt.setName("ignore_shorts").setDescription("skip shorts"))
        .addBooleanOption((opt) => opt.setName("dm").setDescription("also DM the owner"))
        .addBooleanOption((opt) => opt.setName("silent").setDescription("post silently"))
        .addBooleanOption((opt) => opt.setName("enabled").setDescription("pause or resume"))
        .addIntegerOption((opt) =>
          opt
            .setName("interval")
            .setDescription("check every X minutes (5-1440)")
            .setMinValue(5)
            .setMaxValue(1440)
        )
        .addStringOption((opt) =>
          opt
            .setName("clear")
            .setDescription("remove fields: message, footer, keyword, ping_role, color")
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("delete a release feed")
        .addIntegerOption((opt) =>
          opt.setName("id").setDescription("feed id").setRequired(true)
        )
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("show every release feed in this server"))
    .addSubcommand((sub) =>
      sub
        .setName("preview")
        .setDescription("see exactly how the release message will look (only you)")
        .addIntegerOption((opt) =>
          opt.setName("id").setDescription("feed id").setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("test")
        .setDescription("send a sample release post to the channel now")
        .addIntegerOption((opt) =>
          opt.setName("id").setDescription("feed id").setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("check")
        .setDescription("check for new videos right now")
        .addIntegerOption((opt) => opt.setName("id").setDescription("feed id (empty = all)"))
        .addBooleanOption((opt) =>
          opt
            .setName("force")
            .setDescription("send the newest video now, even if it was already saved")
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("pause")
        .setDescription("stop a feed from posting")
        .addIntegerOption((opt) =>
          opt.setName("id").setDescription("feed id").setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("resume")
        .setDescription("start a paused feed again")
        .addIntegerOption((opt) =>
          opt.setName("id").setDescription("feed id").setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("defaults")
        .setDescription("server defaults for new feeds (admin)")
        .addChannelOption((opt) =>
          opt
            .setName("channel")
            .setDescription("default channel for new feeds")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
        .addStringOption((opt) =>
          opt.setName("message").setDescription("default message template").setMaxLength(1900)
        )
        .addBooleanOption((opt) => opt.setName("embed").setDescription("embed or plain text"))
        .addStringOption((opt) => opt.setName("color").setDescription("default hex color"))
        .addRoleOption((opt) => opt.setName("ping_role").setDescription("default ping role"))
        .addBooleanOption((opt) => opt.setName("thumbnail").setDescription("show video pictures"))
        .addStringOption((opt) => opt.setName("footer").setDescription("default footer"))
        .addStringOption((opt) =>
          opt.setName("clear").setDescription("remove defaults: message, footer, ping_role, color")
        )
    )
    .addSubcommand((sub) =>
      sub.setName("placeholders").setDescription("show every custom message variable and how sources work")
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const guildId = interaction.guildId;
    const pool = interaction.client.pool;
    store.setPool(pool);

    try {
      await interaction.deferReply(sub === "list" ? {} : { flags: MessageFlags.Ephemeral });
    } catch {}

    try {
      /* ─────────────── ADD ─────────────── */
      if (sub === "add") {
        const defaults = await store.getDefaults(guildId);
        const channel = interaction.options.getChannel("channel");
        const canManage = canManageGuild(interaction);
        const canMentionEveryone = interaction.memberPermissions?.has(
          PermissionFlagsBits.MentionEveryone
        );

        let channelId = channel?.id || defaults.channelId;
        if (!channelId) {
          return fail(
            interaction,
            "pick a **channel**, or ask an admin to set a default with `/video defaults channel:#channel`."
          );
        }
        if (!canManage && channel && defaults.channelId && channel.id !== defaults.channelId) {
          return fail(
            interaction,
            "only admins can pick a different channel. leave **channel** empty to use the server default."
          );
        }
        if (!canManage && !defaults.channelId) {
          return fail(interaction, "only admins can start a new feed until a default channel is set.");
        }

        const useEmbed = interaction.options.getBoolean("embed") ?? defaults.useEmbed;
        try {
          await resolveTargetChannel(interaction.client, { channelId, useEmbed });
        } catch (err) {
          return fail(interaction, `I cannot post in <#${channelId}>: ${err.message}`);
        }

        const [guildCount, ownerCount] = await Promise.all([
          store.countForGuild(guildId),
          store.countForOwner(guildId, interaction.user.id),
        ]);
        if (guildCount >= MAX_FEEDS_PER_GUILD) {
          return fail(interaction, `this server already has ${MAX_FEEDS_PER_GUILD} feeds. remove one first.`);
        }
        if (ownerCount >= MAX_FEEDS_PER_USER) {
          return fail(interaction, `you already have ${MAX_FEEDS_PER_USER} feeds here. remove one first.`);
        }

        const platform = interaction.options.getString("platform");
        const account = interaction.options.getString("account").trim();
        const color = interaction.options.getString("color");
        const colorHex = color ? parseColor(color) : null;
        if (color && !colorHex) return fail(interaction, "color must be a hex code like `7c7ce0`.");

        let resolved;
        try {
          resolved = await resolveSource({
            platform,
            account,
            feedUrl: interaction.options.getString("feed_url"),
            matchText: interaction.options.getString("match"),
          });
        } catch (err) {
          return fail(interaction, `I could not read that account: ${err.message}`);
        }

        const pingEveryone = interaction.options.getBoolean("ping_everyone") === true;
        if (pingEveryone && !canMentionEveryone) {
          return fail(interaction, "you need the **mention everyone** permission to use `ping_everyone`.");
        }

        const feed = await store.create({
          guildId,
          ownerId: interaction.user.id,
          platform: resolved.platform,
          account: resolved.account,
          feedUrl: resolved.feedUrl,
          resolvedId: resolved.resolvedId,
          sourceKind: resolved.sourceKind,
          matchText: resolved.matchText,
          channelId,
          message: interaction.options.getString("message") ?? defaults.message,
          useEmbed,
          color: colorHex || defaults.color,
          pingRole: interaction.options.getRole("ping_role")?.id ?? defaults.pingRole,
          pingEveryone,
          pingOwner: interaction.options.getBoolean("ping_owner") === true,
          thumbnail: interaction.options.getBoolean("thumbnail") ?? defaults.thumbnail,
          footer: interaction.options.getString("footer") ?? defaults.footer,
          keyword: interaction.options.getString("keyword"),
          ignoreShorts: interaction.options.getBoolean("ignore_shorts") === true,
          dmOwner: interaction.options.getBoolean("dm") === true,
          silent: interaction.options.getBoolean("silent") === true,
          intervalMinutes: interaction.options.getInteger("interval") || 10,
          enabled: true,
        });

        const embed = new EmbedBuilder()
          .setColor(colorOf(feed.color))
          .setTitle(`${E.success} feed #${feed.id} is live`)
          .setDescription(
            [
              `${E.link} watching **${platformLabel(feed.platform)}** \u2192 ${feed.channelId ? `<#${feed.channelId}>` : "no channel"}`,
              `source: \`${clip(feed.feedUrl, 180)}\``,
              "",
              `the first check posts the newest video and saves the rest. after that, each new video posts here.`,
              `first check runs in about a minute (or use \`/video check id:${feed.id}\`).`,
              `if the newest video was already saved, send it now with \`/video check id:${feed.id} force:true\`.`,
            ].join("\n")
          )
          .setFooter({ text: `feed #${feed.id} \u2022 /video preview ${feed.id} shows the exact post` });

        return sendEmbed(interaction, embed);
      }

      /* ─────────────── EDIT ─────────────── */
      if (sub === "edit") {
        const id = interaction.options.getInteger("id");
        const feed = await store.get(id, guildId);
        if (!feed) return fail(interaction, `feed #${id} does not exist in this server.`);
        if (!canManageFeed(interaction, feed)) {
          return fail(interaction, "you can only edit feeds you added, unless you manage this server.");
        }

        const patch = {};
        const platform = interaction.options.getString("platform");
        const account = interaction.options.getString("account");
        const feedUrl = interaction.options.getString("feed_url");
        const match = interaction.options.getString("match");
        const channel = interaction.options.getChannel("channel");
        const message = interaction.options.getString("message");
        const embedOn = interaction.options.getBoolean("embed");
        const color = interaction.options.getString("color");
        const pingRole = interaction.options.getRole("ping_role");
        const pingEveryone = interaction.options.getBoolean("ping_everyone");
        const pingOwner = interaction.options.getBoolean("ping_owner");
        const thumbnail = interaction.options.getBoolean("thumbnail");
        const footer = interaction.options.getString("footer");
        const keyword = interaction.options.getString("keyword");
        const ignoreShorts = interaction.options.getBoolean("ignore_shorts");
        const dm = interaction.options.getBoolean("dm");
        const silent = interaction.options.getBoolean("silent");
        const enabled = interaction.options.getBoolean("enabled");
        const interval = interaction.options.getInteger("interval");
        const clear = interaction.options.getString("clear");

        if (platform) patch.platform = platform;
        if (account !== null) patch.account = account;
        if (feedUrl !== null) patch.feedUrl = feedUrl;
        if (match !== null) patch.matchText = match;
        if (channel) {
          try {
            await resolveTargetChannel(interaction.client, {
              channelId: channel.id,
              useEmbed: embedOn ?? feed.useEmbed,
            });
          } catch (err) {
            return fail(interaction, `I cannot post in <#${channel.id}>: ${err.message}`);
          }
          patch.channelId = channel.id;
        }
        if (message !== null) patch.message = message;
        if (embedOn !== null) patch.useEmbed = embedOn;
        if (color) {
          const hex = parseColor(color);
          if (!hex) return fail(interaction, "color must be a hex code like `7c7ce0`.");
          patch.color = hex;
        }
        if (pingRole) patch.pingRole = pingRole.id;
        if (pingEveryone !== null) {
          if (pingEveryone && !interaction.memberPermissions?.has(PermissionFlagsBits.MentionEveryone)) {
            return fail(interaction, "you need the **mention everyone** permission for that.");
          }
          patch.pingEveryone = pingEveryone;
        }
        if (pingOwner !== null) patch.pingOwner = pingOwner;
        if (thumbnail !== null) patch.thumbnail = thumbnail;
        if (footer !== null) patch.footer = footer;
        if (keyword !== null) patch.keyword = keyword;
        if (ignoreShorts !== null) patch.ignoreShorts = ignoreShorts;
        if (dm !== null) patch.dmOwner = dm;
        if (silent !== null) patch.silent = silent;
        if (enabled !== null) patch.enabled = enabled;
        if (interval !== null) patch.intervalMinutes = interval;

        const cleared = [];
        if (clear) {
          for (const name of clear.split(",").map((s) => s.trim().toLowerCase())) {
            if (name === "message") patch.message = null;
            else if (name === "footer") patch.footer = null;
            else if (name === "keyword") patch.keyword = null;
            else if (name === "ping_role" || name === "ping role") patch.pingRole = null;
            else if (name === "color") patch.color = "7c7ce0";
            else continue;
            cleared.push(name);
          }
        }

        if (!Object.keys(patch).length && !cleared.length) {
          return fail(interaction, "give me at least one thing to change.");
        }

        const sourceChanged = Boolean(platform) || account !== null || feedUrl !== null || match !== null;
        if (sourceChanged) {
          let resolved;
          try {
            resolved = await resolveSource({
              platform: patch.platform || feed.platform,
              account: patch.account ?? feed.account,
              feedUrl: patch.feedUrl !== undefined ? patch.feedUrl : platform ? null : feed.feedUrl,
              matchText: patch.matchText !== undefined ? patch.matchText : feed.matchText,
            });
          } catch (err) {
            return fail(interaction, `I could not read that source: ${err.message}`);
          }
          patch.platform = resolved.platform;
          patch.account = resolved.account;
          patch.feedUrl = resolved.feedUrl;
          patch.resolvedId = resolved.resolvedId;
          patch.sourceKind = resolved.sourceKind;
          patch.matchText = resolved.matchText;
        }

        const updated = await store.update(id, guildId, patch);
        if (sourceChanged) {
          await store.resetFeed(id, guildId).catch(() => {});
        }

        const embed = new EmbedBuilder()
          .setColor(colorOf(updated.color))
          .setTitle(`${E.success} feed #${id} updated`)
          .setDescription(
            [
              "changed: " +
                (Object.keys(patch).length ? Object.keys(patch).map((k) => `\`${k}\``).join(", ") : "nothing"),
              cleared.length ? `cleared: ${cleared.join(", ")}` : null,
              sourceChanged ? "\nthe source changed, so the next check saves the current videos again first." : null,
            ]
              .filter(Boolean)
              .join("\n")
          )
          .addFields(
            { name: "channel", value: updated.channelId ? `<#${updated.channelId}>` : "none", inline: true },
            { name: "status", value: updated.enabled ? "on" : "paused", inline: true },
            { name: "message", value: `\`\`\`\n${clip(updated.message || DEFAULT_MESSAGE, 300)}\n\`\`\`` }
          );
        return sendEmbed(interaction, embed);
      }

      /* ─────────────── REMOVE ─────────────── */
      if (sub === "remove") {
        const id = interaction.options.getInteger("id");
        const feed = await store.get(id, guildId);
        if (!feed) return fail(interaction, `feed #${id} does not exist in this server.`);
        if (!canManageFeed(interaction, feed)) {
          return fail(interaction, "you can only remove feeds you added, unless you manage this server.");
        }
        await store.remove(id, guildId);
        return sendEmbed(
          interaction,
          new EmbedBuilder()
            .setColor(0xff8a00)
            .setTitle(`${E.success} feed #${id} removed`)
            .setDescription("the release feed and its saved video history are gone.")
        );
      }

      /* ─────────────── LIST ─────────────── */
      if (sub === "list") {
        const feeds = await store.list(guildId);
        const defaults = await store.getDefaults(guildId);
        const embed = new EmbedBuilder()
          .setColor(COLOR)
          .setTitle(`${E.link} release feeds`)
          .setFooter({ text: `default channel: ${defaults.channelId ? "#" + defaults.channelId : "not set"}` });

        if (!feeds.length) {
          embed.setDescription(
            "no feeds yet. add one with:\n`/video add platform:YouTube account:@yourname channel:#videos`"
          );
          return sendEmbed(interaction, embed);
        }

        for (const feed of feeds.slice(0, 15)) {
          const pings = [
            feed.pingEveryone ? "@everyone" : null,
            feed.pingRole ? `<@&${feed.pingRole}>` : null,
            feed.pingOwner ? "owner" : null,
          ].filter(Boolean);
          embed.addFields({
            name: `#${feed.id} \u2022 ${feed.enabled ? "on" : "paused"} \u2022 ${platformLabel(feed.platform)} \u2022 ${clip(feed.account, 40)}`,
            value: [
              `channel: ${feed.channelId ? `<#${feed.channelId}>` : "none"} \u2022 every ${feed.intervalMinutes}m \u2022 last ${when(feed.lastChecked)}`,
              feed.lastVideo?.title ? `last: [${clip(feed.lastVideo.title, 50)}](${feed.lastVideo.url})` : "last: nothing yet",
              pings.length ? `pings: ${pings.join(" ")}` : null,
              feed.lastError ? `last error: ${clip(feed.lastError, 80)}` : null,
            ]
              .filter(Boolean)
              .join("\n"),
          });
        }

        if (feeds.length > 15) {
          embed.addFields({ name: "more", value: `${feeds.length - 15} more feeds are not shown.` });
        }
        return sendEmbed(interaction, embed);
      }

      /* ─────────────── PREVIEW / TEST ─────────────── */
      if (sub === "preview" || sub === "test") {
        const id = interaction.options.getInteger("id");
        const feed = await store.get(id, guildId);
        if (!feed) return fail(interaction, `feed #${id} does not exist in this server.`);
        const defaults = await store.getDefaults(guildId);
        const item = sampleItem(feed);
        const guild = interaction.guild;

        if (sub === "preview") {
          const payload = buildPayload(feed, item, guild, defaults);
          return interaction.editReply({
            content: payload.content ? `${payload.content}` : undefined,
            embeds: payload.embeds,
            allowedMentions: { parse: [] },
          });
        }

        if (!feed.channelId) return fail(interaction, "this feed has no channel.");
        const last = testCooldown.get(`${guildId}:${id}`) || 0;
        if (Date.now() - last < TEST_COOLDOWN_MS) {
          return fail(interaction, "please wait a few seconds before testing again.");
        }
        testCooldown.set(`${guildId}:${id}`, Date.now());

        try {
          const sent = await sendAnnouncement(interaction.client, feed, item, defaults, { test: true });
          const channelMessage = sent.channelMessage;
          return sendEmbed(
            interaction,
            new EmbedBuilder()
              .setColor(0x00c853)
              .setTitle(`${E.success} test post sent`)
              .setDescription(
                channelMessage
                  ? `check <#${feed.channelId}>${channelMessage.url ? ` \u2022 [jump to message](${channelMessage.url})` : ""}`
                  : "sent by DM only."
              )
          );
        } catch (err) {
          return fail(interaction, `I could not post there: ${err.message}`);
        }
      }

      /* ─────────────── CHECK ─────────────── */
      if (sub === "check") {
        const id = interaction.options.getInteger("id");
        const force = interaction.options.getBoolean("force") === true && Boolean(id);
        const feeds = id
          ? [await store.get(id, guildId)].filter(Boolean)
          : (await store.list(guildId)).filter((feed) => feed.enabled);

        if (!feeds.length) return fail(interaction, id ? `feed #${id} not found.` : "no feeds to check.");

        const lines = [];
        for (const feed of feeds.slice(0, 6)) {
          const result = await checkFeed(interaction.client, feed, { limit: 5, force });
          if (result.forced) {
            lines.push(result.posted
              ? `#${feed.id} ${platformLabel(feed.platform)}: sent the newest video to <#${feed.channelId}> \u2014 ${clip(result.newest?.title || "untitled", 80)}`
              : `#${feed.id} ${platformLabel(feed.platform)}: could not send \u2014 ${clip(result.error, 160)}`);
          } else if (result.baseline) {
            lines.push(`#${feed.id} ${platformLabel(feed.platform)}: saved ${result.seen} current videos, new ones post from now. use \`/video check id:${feed.id} force:true\` to send the newest one now.`);
          } else if (result.error) {
            lines.push(`#${feed.id} ${platformLabel(feed.platform)}: error \u2014 ${clip(result.error, 160)}`);
          } else {
            lines.push(
              `#${feed.id} ${platformLabel(feed.platform)}: ${result.posted} posted, ${result.fresh ?? 0} new found` +
                (result.skipped ? `, ${result.skipped} skipped by filters` : "") +
                `. channel: <#${feed.channelId}> \u2022 newest: ${clip(result.newest?.title || "none", 60)}`
            );
          }
        }

        return sendEmbed(
          interaction,
          new EmbedBuilder()
            .setColor(0x00c853)
            .setTitle(`${E.timer} check finished`)
            .setDescription(lines.join("\n"))
        );
      }

      /* ─────────────── PAUSE / RESUME ─────────────── */
      if (sub === "pause" || sub === "resume") {
        const id = interaction.options.getInteger("id");
        const feed = await store.get(id, guildId);
        if (!feed) return fail(interaction, `feed #${id} does not exist in this server.`);
        if (!canManageFeed(interaction, feed)) {
          return fail(interaction, "you can only change feeds you added, unless you manage this server.");
        }
        const enabled = sub === "resume";
        await store.update(id, guildId, { enabled });
        return sendEmbed(
          interaction,
          new EmbedBuilder()
            .setColor(enabled ? 0x00c853 : 0xff8a00)
            .setTitle(`${enabled ? E.on : E.off} feed #${id} ${enabled ? "resumed" : "paused"}`)
            .setDescription(enabled ? "new releases will post again." : "no new messages until you resume it.")
        );
      }

      /* ─────────────── DEFAULTS ─────────────── */
      if (sub === "defaults") {
        if (!canManageGuild(interaction)) {
          return fail(interaction, "you need the **manage server** permission.");
        }
        const current = await store.getDefaults(guildId);
        const patch = {};
        const channel = interaction.options.getChannel("channel");
        const message = interaction.options.getString("message");
        const embedOn = interaction.options.getBoolean("embed");
        const color = interaction.options.getString("color");
        const pingRole = interaction.options.getRole("ping_role");
        const thumbnail = interaction.options.getBoolean("thumbnail");
        const footer = interaction.options.getString("footer");
        const clear = interaction.options.getString("clear");

        if (channel) patch.channelId = channel.id;
        if (message !== null) patch.message = message;
        if (embedOn !== null) patch.useEmbed = embedOn;
        if (color) {
          const hex = parseColor(color);
          if (!hex) return fail(interaction, "color must be a hex code like `7c7ce0`.");
          patch.color = hex;
        }
        if (pingRole) patch.pingRole = pingRole.id;
        if (thumbnail !== null) patch.thumbnail = thumbnail;
        if (footer !== null) patch.footer = footer;
        if (clear) {
          for (const name of clear.split(",").map((s) => s.trim().toLowerCase())) {
            if (name === "message") patch.message = null;
            else if (name === "footer") patch.footer = null;
            else if (name === "ping_role" || name === "ping role") patch.pingRole = null;
            else if (name === "color") patch.color = "7c7ce0";
          }
        }

        const next = Object.keys(patch).length ? await store.setDefaults(guildId, patch) : current;
        const embed = new EmbedBuilder()
          .setColor(colorOf(next.color))
          .setTitle(`${E.settings} server defaults`)
          .addFields(
            { name: "channel", value: next.channelId ? `<#${next.channelId}>` : "not set", inline: true },
            { name: "style", value: `${next.useEmbed ? "embed" : "plain"} \u2022 ${next.thumbnail ? "picture" : "no picture"}`, inline: true },
            { name: "ping role", value: next.pingRole ? `<@&${next.pingRole}>` : "none", inline: true },
            { name: "message", value: `\`\`\`\n${clip(next.message || DEFAULT_MESSAGE, 400)}\n\`\`\`` },
            { name: "footer", value: next.footer ? clip(next.footer, 150) : "none" }
          )
          .setFooter({ text: "new feeds use these values unless you set their own" });
        return sendEmbed(interaction, embed);
      }

      /* ─────────────── PLACEHOLDERS ─────────────── */
      if (sub === "placeholders") {
        const embed = new EmbedBuilder()
          .setColor(COLOR)
          .setTitle(`${E.ai} custom messages and sources`)
          .setDescription(
            [
              "put these anywhere in `message` or `footer`:",
              PLACEHOLDER_LIST.map(([key, what]) => `\`${key}\` \u2014 ${what}`).join("\n"),
            ].join("\n\n")
          )
          .addFields(
            {
              name: "no API needed",
              value: [
                "YouTube, Odysee, BitChute, Dailymotion and SoundCloud read their public feed directly.",
                "Twitch, Kick, TikTok, Instagram and X have no public feed, so I watch their public page (`feed_url` + `match` make that stronger).",
                "`Custom RSS / Atom` and `Any page` work with any site that shows releases in a feed or in links.",
              ].join("\n"),
            },
            {
              name: "examples",
              value: [
                "`/video add platform:YouTube account:@yourname channel:#videos`",
                "`/video add platform:TikTok account:yourname channel:#clips message:{title} {url}`",
                "`/video add platform:custom account:mysite feed_url:https://mysite.com/rss`",
                "`/video add platform:page account:https://site.com/videos match:/watch/`",
              ].join("\n"),
            },
            {
              name: "notes",
              value: [
                "first check posts the newest video once and saves the older ones, so old videos never spam the channel.",
                "the bot checks each feed on its own `interval` (5-1440 minutes).",
                "`silent` posts without a notification; `dm` also sends the post to the owner.",
              ].join("\n"),
            }
          );
        return sendEmbed(interaction, embed);
      }

      return fail(interaction, "unknown subcommand.");
    } catch (err) {
      console.error("video command error:", err);
      return fail(interaction, `something broke: ${clip(err.message, 200)}`);
    }
  },
};
