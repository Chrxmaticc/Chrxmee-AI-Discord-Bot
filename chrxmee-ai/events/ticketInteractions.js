// events/ticketInteractions.js
// Handles persistent ticket panel, forms, priority selection, ticket buttons, and rating buttons.

const { EmbedBuilder } = require("discord.js");
const tickets = require("../cogs/tickets");

module.exports = {
  name: "interactionCreate",
  async execute(interaction) {
    const client = interaction.client;
    const pool = client?.pool;
    if (!pool) return;

    // Rating buttons work in DMs too.
    if (interaction.isButton() && interaction.customId.startsWith("ticket_rate:")) {
      try {
        const [, channelId, ratingRaw] = interaction.customId.split(":");
        const rating = Number(ratingRaw);
        if (!channelId || !Number.isInteger(rating) || rating < 1 || rating > 5) {
          return interaction.reply({ content: "invalid rating.", ephemeral: !!interaction.guild }).catch(() => {});
        }
        const ticket = await tickets.getTicketByChannelAnyStatus(pool, channelId);
        if (!ticket || String(ticket.user_id) !== String(interaction.user.id)) {
          return interaction.reply({ content: "this rating is not for your ticket.", ephemeral: !!interaction.guild }).catch(() => {});
        }
        await pool.query(
          `UPDATE ticket_channels SET rating = $1 WHERE channel_id = $2`,
          [rating, String(channelId)]
        );
        return interaction.reply({ content: `thanks for rating your ticket **${rating}/5** ⭐`, ephemeral: !!interaction.guild }).catch(() => {});
      } catch (err) {
        console.error("[tickets] rating error:", err.message);
        if (!interaction.replied && !interaction.deferred) {
          interaction.reply({ content: "something went wrong.", ephemeral: true }).catch(() => {});
        }
        return;
      }
    }

    if (!interaction.guild) return;

    try {
      // Panel category select -> start form.
      if (interaction.isStringSelectMenu() && interaction.customId === "ticket_panel_select") {
        const category = await tickets.getCategory(pool, interaction.guildId, interaction.values[0]);
        if (!category) {
          return interaction.reply({ content: "that ticket category no longer exists.", ephemeral: true }).catch(() => {});
        }
        const settings = await tickets.getSettings(pool, interaction.guildId);
        return await tickets.beginTicketFlow(interaction, client, category, settings);
      }

      // Modal submit -> validate answers and ask for priority.
      if (interaction.isModalSubmit() && interaction.customId.startsWith("ticket_form:")) {
        const token = interaction.customId.slice("ticket_form:".length);
        const pending = await tickets.getPending(pool, token);
        if (!pending || String(pending.user_id) !== String(interaction.user.id) || String(pending.guild_id) !== String(interaction.guildId)) {
          return interaction.reply({ content: "this form expired. click the ticket panel again.", ephemeral: true }).catch(() => {});
        }
        const category = await tickets.getCategory(pool, interaction.guildId, pending.category_id);
        if (!category) {
          await tickets.deletePending(pool, token);
          return interaction.reply({ content: "that ticket category no longer exists.", ephemeral: true }).catch(() => {});
        }
        const questions = tickets.parseQuestions(category.questions);
        const answers = questions.map((_, i) => {
          try { return interaction.fields.getTextInputValue(`q_${i}`).trim(); }
          catch { return ""; }
        });
        await tickets.updatePendingAnswers(pool, token, answers);
        return interaction.reply({
          content: "select a priority to open your ticket:",
          components: [tickets.buildPriorityRow(token)],
          ephemeral: true,
        }).catch(() => {});
      }

      // Priority select -> create the ticket channel.
      if (interaction.isStringSelectMenu() && interaction.customId.startsWith("ticket_priority:")) {
        const token = interaction.customId.slice("ticket_priority:".length);
        const pending = await tickets.getPending(pool, token);
        if (!pending || String(pending.user_id) !== String(interaction.user.id) || String(pending.guild_id) !== String(interaction.guildId)) {
          return interaction.reply({ content: "this form expired. click the ticket panel again.", ephemeral: true }).catch(() => {});
        }

        const category = await tickets.getCategory(pool, interaction.guildId, pending.category_id);
        const settings = await tickets.getSettings(pool, interaction.guildId);
        if (!category || !settings || !settings.enabled) {
          await tickets.deletePending(pool, token);
          return interaction.reply({ content: "tickets are disabled or that category was removed.", ephemeral: true }).catch(() => {});
        }

        const priority = tickets.PRIORITIES[interaction.values[0]] ? interaction.values[0] : "medium";
        const existing = await tickets.getOpenTicketForUser(pool, interaction.guildId, interaction.user.id, category.category_id);
        if (existing) {
          await tickets.deletePending(pool, token);
          return interaction.reply({ content: `you already have an open ticket: <#${existing.channel_id}>`, ephemeral: true }).catch(() => {});
        }

        await interaction.deferReply({ ephemeral: true });
        const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
        if (!member) {
          await tickets.deletePending(pool, token);
          return interaction.editReply("i could not find you in this server.");
        }

        let channel;
        try {
          channel = await tickets.createTicket({
            client,
            guild: interaction.guild,
            member,
            category,
            settings,
            priority,
            answers: Array.isArray(pending.answers) ? pending.answers : [],
          });
        } catch (err) {
          console.error("[tickets] create failed:", err);
          return interaction.editReply(`failed to open the ticket: ${String(err.message || err).slice(0, 200)}`);
        }
        await tickets.deletePending(pool, token);
        return interaction.editReply(`ticket opened: <#${channel.id}>`);
      }

      // Persistent buttons inside a ticket channel.
      if (interaction.isButton() && ["ticket_close", "ticket_claim", "ticket_unclaim"].includes(interaction.customId)) {
        const ticket = await tickets.getTicketByChannel(pool, interaction.guildId, interaction.channelId);
        if (!ticket) {
          return interaction.reply({ content: "this channel is not an open ticket.", ephemeral: true }).catch(() => {});
        }
        const category = await tickets.getCategory(pool, interaction.guildId, ticket.category_id);
        const settings = await tickets.getSettings(pool, interaction.guildId);
        const staff = tickets.isStaff(interaction.member, category, interaction.guild, interaction.memberPermissions);

        if (interaction.customId === "ticket_close") {
          const allowed = staff || String(ticket.user_id) === String(interaction.user.id);
          if (!allowed) {
            return interaction.reply({ content: "only the ticket opener or staff can close this ticket.", ephemeral: true }).catch(() => {});
          }
          await interaction.reply({ content: "closing ticket...", ephemeral: true }).catch(() => {});
          return await tickets.closeTicket(client, interaction.guild, interaction.channel, ticket, settings, {
            closedBy: interaction.member,
            reason: "closed with ticket button",
          });
        }

        if (!staff) {
          return interaction.reply({ content: "only staff can claim or unclaim tickets.", ephemeral: true }).catch(() => {});
        }

        if (interaction.customId === "ticket_claim") {
          if (ticket.claimed_by && String(ticket.claimed_by) === String(interaction.user.id)) {
            return interaction.reply({ content: "you already claimed this ticket.", ephemeral: true }).catch(() => {});
          }
          await pool.query(
            `UPDATE ticket_channels SET claimed_by = $1 WHERE channel_id = $2`,
            [String(interaction.user.id), String(ticket.channel_id)]
          );
          await interaction.channel.send({
            embeds: [new EmbedBuilder().setColor(tickets.COLOR).setDescription(`✅ ticket claimed by <@${interaction.user.id}>.`)],
          }).catch(() => {});
          return interaction.reply({ content: "ticket claimed.", ephemeral: true }).catch(() => {});
        }

        if (interaction.customId === "ticket_unclaim") {
          await pool.query(
            `UPDATE ticket_channels SET claimed_by = NULL WHERE channel_id = $1`,
            [String(ticket.channel_id)]
          );
          await interaction.channel.send({
            embeds: [new EmbedBuilder().setColor(tickets.COLOR).setDescription(`↩️ ticket unclaimed by <@${interaction.user.id}>.`)],
          }).catch(() => {});
          return interaction.reply({ content: "ticket unclaimed.", ephemeral: true }).catch(() => {});
        }
      }
    } catch (err) {
      console.error("[tickets] interaction error:", err);
      if (!interaction.replied && !interaction.deferred) {
        interaction.reply({ content: "something went wrong with the ticket.", ephemeral: true }).catch(() => {});
      } else if (interaction.deferred && !interaction.replied) {
        interaction.editReply("something went wrong with the ticket.").catch(() => {});
      }
    }
  },
};
