// events/reportInteractions.js
// Handles the "open ticket" button on reports.

const { EmbedBuilder, PermissionFlagsBits } = require("discord.js");
const reports = require("../utils/reports");
const tickets = require("../cogs/tickets");

module.exports = {
  name: "interactionCreate",
  async execute(interaction) {
    if (!interaction.isButton || !interaction.isButton()) return;
    if (!interaction.customId.startsWith("report_ticket:")) return;

    const client = interaction.client;
    const pool = client?.pool;
    if (!pool) return;

    if (!interaction.guild) {
      return interaction.reply({ content: "reports only work in servers.", ephemeral: true }).catch(() => {});
    }

    const id = Number(interaction.customId.slice("report_ticket:".length));
    if (!Number.isInteger(id) || id <= 0) {
      return interaction.reply({ content: "bad report id.", ephemeral: true }).catch(() => {});
    }

    try {
      const report = await reports.getReport(pool, interaction.guildId, id);
      if (!report) {
        return interaction.reply({ content: "that report no longer exists.", ephemeral: true }).catch(() => {});
      }

      const perms = interaction.memberPermissions || interaction.member?.permissions;
      const isStaff = !!(
        perms?.has?.(PermissionFlagsBits.ManageMessages) ||
        perms?.has?.(PermissionFlagsBits.ManageGuild) ||
        perms?.has?.(PermissionFlagsBits.Administrator) ||
        (interaction.guild.ownerId && interaction.user.id === interaction.guild.ownerId)
      );
      if (!isStaff && String(interaction.user.id) !== String(report.reporter_id)) {
        return interaction.reply({
          content: "only the reporter or staff can open a ticket for this report.",
          ephemeral: true,
        }).catch(() => {});
      }

      await interaction.deferReply({ ephemeral: true });

      const settings = await reports.getSettings(pool, interaction.guildId);
      if (!settings?.ticket_enabled) {
        return interaction.editReply("tickets from reports are disabled in this server.").catch(() => {});
      }

      const ticketSettings = await tickets.getSettings(pool, interaction.guildId);
      if (!ticketSettings || !ticketSettings.enabled) {
        return interaction.editReply("the ticket system is not set up in this server. staff can run `/ticket setup`.").catch(() => {});
      }

      if (report.ticket_channel_id) {
        const old = interaction.guild.channels.cache.get(String(report.ticket_channel_id)) ||
          await interaction.guild.channels.fetch(String(report.ticket_channel_id)).catch(() => null);
        if (old) {
          return interaction.editReply(`a ticket is already open for this report: <#${old.id}>`).catch(() => {});
        }
      }

      const categories = await tickets.getCategories(pool, interaction.guildId);
      if (!categories.length) {
        return interaction.editReply("no ticket categories are set up. staff can add one with `/ticket category add`.").catch(() => {});
      }
      const category = categories.find((c) => String(c.category_id) === String(settings.ticket_category_id)) || categories[0];

      const reporterId = String(report.reporter_id);
      const reporterMember = await interaction.guild.members.fetch(reporterId).catch(() => null);
      if (!reporterMember) {
        return interaction.editReply("the reporter is no longer in this server, so a ticket cannot be opened for them.").catch(() => {});
      }

      const existing = await tickets.getOpenTicketForUser(pool, interaction.guildId, reporterId, category.category_id);
      if (existing) {
        await reports.setReportTicket(pool, interaction.guildId, report.id, existing.channel_id).catch(() => {});
        return interaction.editReply(`<@${reporterId}> already has an open ticket: <#${existing.channel_id}>`).catch(() => {});
      }

      let channel;
      try {
        channel = await tickets.createTicket({
          client,
          guild: interaction.guild,
          member: reporterMember,
          category,
          settings: ticketSettings,
          priority: "medium",
          answers: [],
        });
      } catch (err) {
        console.error("[report] ticket create failed:", err.message);
        return interaction.editReply(`could not open the ticket: ${String(err.message || err).slice(0, 200)}`).catch(() => {});
      }

      await reports.setReportTicket(pool, interaction.guildId, report.id, channel.id).catch(() => {});

      const fields = [
        { name: "type", value: String(report.type || "general").slice(0, 256), inline: true },
        { name: "opened for", value: `<@${reporterId}>`, inline: true },
        { name: "reason", value: String(report.reason || "none").slice(0, 1024), inline: false },
      ];
      if (report.reported_user_id) {
        fields.push({ name: "reported user", value: `<@${report.reported_user_id}>`, inline: true });
      }
      if (report.message_link) {
        fields.push({ name: "message", value: String(report.message_link).slice(0, 1024), inline: false });
      }
      const info = new EmbedBuilder()
        .setColor(reports.COLOR)
        .setTitle(`report #${report.id}`)
        .setDescription(`ticket opened from report #${report.id}.`)
        .addFields(...fields)
        .setTimestamp();
      await channel.send({ embeds: [info] }).catch(() => {});

      return interaction.editReply(`ticket opened: <#${channel.id}>`).catch(() => {});
    } catch (err) {
      console.error("[report] ticket button error:", err.message);
      if (!interaction.replied && !interaction.deferred) {
        return interaction.reply({ content: "something went wrong.", ephemeral: true }).catch(() => {});
      }
      return interaction.editReply("something went wrong.").catch(() => {});
    }
  },
};
