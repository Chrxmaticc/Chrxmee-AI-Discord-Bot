const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require("discord.js");
const { getPreferences, applyPayloadPreferences } = require("../utils/preferences");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  sneaky: "<:sneaky:1527401423690792970>",
  angry: "<:angry_cry:1526029511882440744>",
};

const BASE_COLOR = 0x7c7ce0;
const ERROR_COLOR = 0xff3b3b;
const OK_COLOR = 0x57f287;
const MAX_SNIPES = 500;

function jumpLink(item) {
  if (!item?.messageId || !item.channelId) return null;
  const guildPart = item.guildId || "@me";
  return `https://discord.com/channels/${guildPart}/${item.channelId}/${item.messageId}`;
}

function codeBlock(text, limit = 3800) {
  const raw = String(text ?? "");
  if (!raw.trim()) return "*(no text content)*";
  const clipped = raw.length > limit ? `${raw.slice(0, limit)}…` : raw;
  return `\`\`\`\n${clipped.replace(/```/g, "`\u200b``")}\n\`\`\``;
}

function toMillis(ts) {
  if (ts instanceof Date) return ts.getTime();
  const num = Number(ts);
  if (Number.isFinite(num) && num > 0) return num;
  const parsed = Date.parse(ts);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function normalizeEntry(entry) {
  const author = entry.author;
  const authorTag = entry.authorTag
    || (author && typeof author === "object" ? (author.tag || author.username || "unknown") : (author || "unknown"));
  const authorId = entry.authorId || (author && typeof author === "object" ? author.id : null);
  let authorAvatar = entry.authorAvatar || entry.avatarURL || null;
  if (!authorAvatar && author && typeof author === "object" && typeof author.displayAvatarURL === "function") {
    try { authorAvatar = author.displayAvatarURL({ size: 128 }); } catch {}
  }
  const attachments = Array.isArray(entry.attachments)
    ? entry.attachments
    : [];
  return {
    ...entry,
    authorTag,
    authorId,
    authorAvatar,
    attachments,
    timestamp: toMillis(entry.timestamp),
    createdTimestamp: entry.createdTimestamp ? toMillis(entry.createdTimestamp) : null,
  };
}

function buildEmbed(kind, list, index) {
  const total = list.length;
  const item = list[index];
  const embed = new EmbedBuilder().setColor(BASE_COLOR);

  if (kind === "deleted") {
    embed
      .setTitle(`${E.sneaky} deleted message`)
      .setAuthor({ name: item.authorTag || "unknown", iconURL: item.authorAvatar || undefined })
      .setDescription(codeBlock(item.content))
      .setTimestamp(item.timestamp);

    const fields = [];
    if (item.authorId) fields.push({ name: "author", value: `<@${item.authorId}>`, inline: true });
    if (item.channelId) fields.push({ name: "channel", value: `<#${item.channelId}>`, inline: true });
    fields.push({ name: "deleted", value: `<t:${Math.floor(item.timestamp / 1000)}:R>`, inline: true });
    if (item.createdTimestamp) fields.push({ name: "sent", value: `<t:${Math.floor(item.createdTimestamp / 1000)}:R>`, inline: true });
    const link = jumpLink(item);
    if (link) fields.push({ name: "message", value: `[jump to message](${link})`, inline: true });

    if (item.attachments?.length) {
      const lines = item.attachments.slice(0, 10).map(att =>
        `[${String(att.name || "attachment").slice(0, 60)}](${att.url})`
      );
      fields.push({ name: `attachments (${item.attachments.length})`, value: lines.join("\n").slice(0, 1024), inline: false });
      const firstImage = item.attachments.find(att =>
        String(att.contentType || "").startsWith("image/") || /\.(png|jpe?g|gif|webp)(\?|$)/i.test(String(att.url || ""))
      );
      if (firstImage?.url) embed.setImage(firstImage.url);
    }
    if (item.embeds) fields.push({ name: "embeds", value: `${item.embeds}`, inline: true });
    if (fields.length) embed.addFields(fields);
  } else if (kind === "edited") {
    const before = item.oldContent ?? item.before ?? "";
    const after = item.newContent ?? item.content ?? item.after ?? "";
    embed
      .setTitle(`${E.sneaky} edited message`)
      .setAuthor({ name: item.authorTag || "unknown", iconURL: item.authorAvatar || undefined })
      .addFields(
        { name: "before", value: codeBlock(before, 950), inline: false },
        { name: "after", value: codeBlock(after, 950), inline: false }
      )
      .setTimestamp(item.timestamp);

    const fields = [];
    if (item.authorId) fields.push({ name: "author", value: `<@${item.authorId}>`, inline: true });
    if (item.channelId) fields.push({ name: "channel", value: `<#${item.channelId}>`, inline: true });
    fields.push({ name: "edited", value: `<t:${Math.floor(item.timestamp / 1000)}:R>`, inline: true });
    const link = jumpLink(item);
    if (link) fields.push({ name: "message", value: `[jump to message](${link})`, inline: true });
    embed.addFields(fields);
  } else {
    embed
      .setTitle(`${E.sneaky} removed reaction`)
      .setDescription(item.messageContent ? `**message**\n${codeBlock(item.messageContent, 900)}` : "*message content unavailable*")
      .addFields(
        { name: "reaction", value: String(item.emoji || "unknown").slice(0, 200), inline: true },
        { name: "user", value: item.userId ? `<@${item.userId}>` : (item.userTag || "unknown"), inline: true },
        { name: "channel", value: item.channelId ? `<#${item.channelId}>` : "unknown", inline: true },
        { name: "time", value: `<t:${Math.floor(item.timestamp / 1000)}:R>`, inline: true }
      )
      .setTimestamp(item.timestamp);
  }

  embed.setFooter({ text: `${kind} snipe ${index + 1} of ${total} · use the buttons to browse` });
  return embed;
}

function navigationRow(kind, index, total) {
  const atStart = index <= 0;
  const atEnd = index >= total - 1;
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`snipe:nav:${kind}:first`)
      .setLabel("« first")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(atStart),
    new ButtonBuilder()
      .setCustomId(`snipe:nav:${kind}:prev`)
      .setLabel("‹ prev")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(atStart),
    new ButtonBuilder()
      .setCustomId(`snipe:nav:${kind}:page`)
      .setLabel(`${index + 1} / ${total}`)
      .setStyle(ButtonStyle.Primary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`snipe:nav:${kind}:next`)
      .setLabel("next ›")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(atEnd),
    new ButtonBuilder()
      .setCustomId(`snipe:nav:${kind}:last`)
      .setLabel("last »")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(atEnd)
  );
}

function buildPayload(kind, list, index, prefs) {
  const payload = {
    embeds: [buildEmbed(kind, list, index)],
    components: [navigationRow(kind, index, list.length)],
  };
  return applyPayloadPreferences(payload, prefs);
}

function emptyPayload(kind, prefs) {
  const labels = {
    deleted: "deleted messages",
    edited: "edited messages",
    reaction: "removed reactions",
  };
  const embed = new EmbedBuilder()
    .setColor(ERROR_COLOR)
    .setTitle(`${E.error} nothing to snipe`)
    .setDescription(`${E.angry} no ${labels[kind] || "snipes"} saved in this channel yet.`);
  return applyPayloadPreferences({ embeds: [embed] }, prefs);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("snipe")
    .setDescription("browse deleted and edited messages, or removed reactions")
    .addSubcommand(sub =>
      sub.setName("deleted").setDescription("browse deleted messages in this channel")
    )
    .addSubcommand(sub =>
      sub.setName("edited").setDescription("browse edited messages in this channel")
    )
    .addSubcommand(sub =>
      sub.setName("reaction").setDescription("browse removed reactions in this channel")
    )
    .addSubcommand(sub =>
      sub.setName("clear").setDescription("clear snipe history for this channel")
        .addStringOption(opt =>
          opt.setName("type").setDescription("what to clear").setRequired(false)
            .addChoices(
              { name: "everything", value: "all" },
              { name: "deleted messages", value: "deleted" },
              { name: "edited messages", value: "edited" },
              { name: "removed reactions", value: "reactions" }
            )
        )
    ),

  async execute(interaction) {
    const client = interaction.client;
    const sub = interaction.options.getSubcommand();
    const channelId = interaction.channelId;
    const pool = client?.pool;
    const prefs = await getPreferences(pool, interaction.user.id);

    if (sub === "clear") {
      let allowed = false;
      try {
        allowed = Boolean(
          interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageMessages)
          || interaction.member?.permissions?.has?.(PermissionFlagsBits.ManageMessages)
        );
      } catch {}
      if (!allowed) {
        const embed = new EmbedBuilder()
          .setColor(ERROR_COLOR)
          .setTitle(`${E.error} missing permission`)
          .setDescription("you need **Manage Messages** to clear snipe history.");
        return interaction.reply({ embeds: [embed], flags: 64 }).catch(() => {});
      }
      const type = interaction.options.getString("type") || "all";
      if (!client.snipes) client.snipes = new Map();
      if (!client.editSnipes) client.editSnipes = new Map();
      if (!client.reactionSnipes) client.reactionSnipes = new Map();
      const counts = { deleted: 0, edited: 0, reactions: 0 };
      const lines = [];
      if (type === "all" || type === "deleted") {
        counts.deleted = (client.snipes.get(channelId) || []).length;
        client.snipes.delete(channelId);
        lines.push(`**${counts.deleted}** deleted messages`);
      }
      if (type === "all" || type === "edited") {
        counts.edited = (client.editSnipes.get(channelId) || []).length;
        client.editSnipes.delete(channelId);
        lines.push(`**${counts.edited}** edited messages`);
      }
      if (type === "all" || type === "reaction" || type === "reactions") {
        counts.reactions = (client.reactionSnipes.get(channelId) || []).length;
        client.reactionSnipes.delete(channelId);
        lines.push(`**${counts.reactions}** removed reactions`);
      }
      const embed = new EmbedBuilder()
        .setColor(OK_COLOR)
        .setTitle(`${E.success} snipe history cleared`)
        .setDescription(`cleared ${lines.join(", ")} from this channel.`)
        .setFooter({ text: "/snipe clear · only this channel" });
      return interaction.reply({ embeds: [embed], flags: 64 }).catch(() => {});
    }

    const kind = sub === "edited" ? "edited" : sub === "reaction" ? "reaction" : "deleted";
    const store = kind === "deleted" ? client.snipes : kind === "edited" ? client.editSnipes : client.reactionSnipes;
    const raw = Array.isArray(store?.get?.(channelId)) ? store.get(channelId) : [];
    const list = raw.map(normalizeEntry).slice(0, MAX_SNIPES);

    await interaction.deferReply().catch(() => {});

    if (!list.length) {
      const payload = emptyPayload(kind, prefs);
      return interaction.editReply(payload).catch(() => interaction.followUp(payload).catch(() => {}));
    }

    let index = 0;
    const payload = buildPayload(kind, list, index, prefs);
    await interaction.editReply(payload).catch(() => interaction.followUp(payload).catch(() => {}));

    let replyMessage = null;
    try { replyMessage = await interaction.fetchReply(); } catch { replyMessage = null; }
    if (!replyMessage || typeof replyMessage.createMessageComponentCollector !== "function") return;

    const collector = replyMessage.createMessageComponentCollector({ time: 300000 });
    collector.on("collect", async (button) => {
      if (button.user.id !== interaction.user.id) {
        return button.reply({ content: `${E.error} this snipe menu is not for you.`, flags: 64 }).catch(() => {});
      }
      const parts = String(button.customId || "").split(":");
      if (parts[0] !== "snipe" || parts[1] !== "nav") return;
      const action = parts[3];
      if (action === "first") index = 0;
      else if (action === "prev") index = Math.max(0, index - 1);
      else if (action === "next") index = Math.min(list.length - 1, index + 1);
      else if (action === "last") index = list.length - 1;
      else return button.deferUpdate().catch(() => {});
      await button.update(buildPayload(kind, list, index, prefs)).catch(() => {});
    });
    collector.on("end", () => {
      if (typeof replyMessage.edit === "function") replyMessage.edit({ components: [] }).catch(() => {});
    });
  },
};
