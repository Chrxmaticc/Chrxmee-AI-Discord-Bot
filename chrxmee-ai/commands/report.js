const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require("discord.js");
const reports = require("../utils/reports");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  agree: "<:agreed:1525639597135237131>",
  settings: "<:Settings:1525601248278216725>",
};

function parseMessageRef(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const link = text.match(/https?:\/\/(?:www\.)?discord(?:app)?\.com\/channels\/(\d+|@me)\/(\d+)\/(\d+)/i);
  if (link) {
    return { guildId: link[1], channelId: link[2], messageId: link[3], link: link[0] };
  }
  if (/^\d{17,20}$/.test(text)) {
    return { guildId: null, channelId: null, messageId: text, link: null };
  }
  return { invalid: true };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("report")
    .setDescription("report a user, message, or problem to staff")
    .setDMPermission(false)
    .addStringOption((o) =>
      o.setName("reason").setDescription("what happened?").setRequired(true).setMaxLength(1000)
    )
    .addUserOption((o) =>
      o.setName("user").setDescription("the user you are reporting (optional)").setRequired(false)
    )
    .addStringOption((o) =>
      o.setName("type").setDescription("report type (default: general)").setRequired(false).setMaxLength(40).setAutocomplete(true)
    )
    .addStringOption((o) =>
      o.setName("message").setDescription("message link or message id (optional)").setRequired(false).setMaxLength(500)
    ),

  async autocomplete(interaction, client) {
    try {
      const focused = interaction.options.getFocused(true);
      if (focused.name !== "type" || !interaction.guildId) return interaction.respond([]);
      const query = String(focused.value || "").toLowerCase();
      const types = await reports.getTypes(client.pool, interaction.guildId);
      const list = types
        .filter((t) => t.name.startsWith(query) || t.name.includes(query) || String(t.description || "").toLowerCase().includes(query))
        .slice(0, 25)
        .map((t) => ({ name: `${t.name}${t.description ? ` — ${t.description}` : ""}`.slice(0, 100), value: t.name }));
      return interaction.respond(list);
    } catch {
      try { await interaction.respond([]); } catch {}
    }
  },

  async execute(interaction, client) {
    const pool = client.pool;
    const guild = interaction.guild;

    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); }
    catch { try { await interaction.deferReply(); } catch {} }

    const send = async (embed, components) =>
      interaction.editReply({ embeds: [embed], components })
        .catch(() => interaction.followUp({ embeds: [embed], components, ephemeral: true }).catch(() => {}));
    const fail = (msg) =>
      send(new EmbedBuilder().setColor(reports.COLOR_ERR).setDescription(`${E.error} ${msg}`));

    if (!guild) return fail("reports only work in servers.");

    try {
      const reason = String(interaction.options.getString("reason") || "").trim().slice(0, 1000);
      if (!reason) return fail("give a reason for the report.");

      const settings = await reports.getSettings(pool, guild.id);
      if (!settings || !settings.channel_id) {
        return fail("reports are not set up in this server. staff can pick a channel with `/reports channel`.");
      }
      if (!settings.enabled) {
        return fail("reports are disabled in this server.");
      }

      const types = await reports.ensureTypes(pool, guild.id);
      const typeRaw = reports.normalizeTypeName(interaction.options.getString("type") || "");
      let type = null;
      if (typeRaw) {
        type = types.find((t) => t.name === typeRaw) || null;
        if (!type) {
          return fail(
            `unknown report type **${typeRaw}**. available: ${types.map((t) => `\`${t.name}\``).join(", ") || "none"}`
          );
        }
      } else {
        type = types.find((t) => t.name === "general") || types[0] || { name: "general", ping_role_id: null };
      }

      let targetUser = interaction.options.getUser("user") || null;
      const rawMessage = String(interaction.options.getString("message") || "").trim();
      let messageLink = null;
      let messageSnippet = null;

      if (rawMessage) {
        const ref = parseMessageRef(rawMessage);
        if (!ref || ref.invalid) {
          return fail("`message` must be a message link or a message id.");
        }
        messageLink = ref.link;
        const linkGuildId = ref.guildId || String(guild.id);
        const linkChannelId = ref.channelId || String(interaction.channelId);
        if (linkGuildId === String(guild.id)) {
          try {
            const ch = guild.channels.cache.get(linkChannelId) || await guild.channels.fetch(linkChannelId).catch(() => null);
            const msg = ch?.messages?.fetch ? await ch.messages.fetch(ref.messageId).catch(() => null) : null;
            if (msg) {
              if (!messageLink) messageLink = msg.url;
              const body = msg.cleanContent || msg.content || "";
              messageSnippet = `${msg.author?.tag || "unknown"}: ${body}`.trim().slice(0, 400) || null;
              if (!targetUser && msg.author && !msg.author.bot) targetUser = msg.author;
            }
          } catch {}
        }
        if (!messageLink) messageLink = `https://discord.com/channels/${guild.id}/${linkChannelId}/${ref.messageId}`;
      }

      const channel = guild.channels.cache.get(String(settings.channel_id)) ||
        await guild.channels.fetch(String(settings.channel_id)).catch(() => null);
      if (!channel || typeof channel.send !== "function") {
        return fail("the report channel is missing. staff need to set it again with `/reports channel`.");
      }

      const report = await reports.createReport(pool, {
        guildId: guild.id,
        reporterId: interaction.user.id,
        reportedUserId: targetUser?.id || null,
        type: type.name,
        reason,
        messageLink,
        messageSnippet,
      });

      const logPayload = reports.buildReportLog({
        report,
        reporter: interaction.user,
        target: targetUser,
        type,
        ticketEnabled: !!settings.ticket_enabled,
        guildName: guild.name,
      });

      try {
        await channel.send(logPayload);
      } catch (err) {
        await reports.deleteReport(pool, report.id);
        return fail(`could not send the report to <#${channel.id}>: ${String(err.message || err).slice(0, 150)}`);
      }

      const confirm = reports.buildReportConfirm({
        report,
        type,
        ticketEnabled: !!settings.ticket_enabled,
      });
      return interaction.editReply(confirm)
        .catch(() => interaction.followUp({ ...confirm, ephemeral: true }).catch(() => {}));
    } catch (err) {
      console.error("[report] error:", err.message);
      return fail("something went wrong while sending your report.");
    }
  },
};
