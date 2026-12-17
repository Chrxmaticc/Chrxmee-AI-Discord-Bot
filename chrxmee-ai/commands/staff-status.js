const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const { isManager, isConfiguredStaff, expireLeaveRequests } = require("../cogs/protection/staff");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("staff-status")
    .setDescription("Request or view a staff leave of absence")
    .setDMPermission(false)
    .addSubcommand((sub) => sub.setName("request").setDescription("Request a leave of absence")
      .addIntegerOption((option) => option.setName("days").setDescription("Leave duration in days").setRequired(true).setMinValue(1).setMaxValue(90))
      .addStringOption((option) => option.setName("reason").setDescription("Reason for the request").setRequired(true).setMaxLength(1000)))
    .addSubcommand((sub) => sub.setName("view").setDescription("View your active leave request")
      .addUserOption((option) => option.setName("user").setDescription("Staff member (managers only)"))),
  async execute(interaction) {
    const pool = interaction.client.pool;
    const action = interaction.options.getSubcommand();
    await expireLeaveRequests(interaction.client, interaction.guildId);
    if (action === "request") {
      if (!await isConfiguredStaff(interaction)) {
        return interaction.reply({ content: "You need the configured staff role to request leave.", ephemeral: true });
      }
      const active = await pool.query(
        `SELECT id FROM loa_requests WHERE guild_id = $1 AND user_id = $2
         AND status IN ('PENDING', 'APPROVED') AND end_date > NOW() LIMIT 1`,
        [interaction.guildId, interaction.user.id]
      );
      if (active.rowCount) return interaction.reply({ content: "You already have an active or pending leave request.", ephemeral: true });

      const days = interaction.options.getInteger("days");
      const reason = interaction.options.getString("reason");
      const result = await pool.query(
        `INSERT INTO loa_requests (guild_id, user_id, type, reason, start_date, end_date)
         VALUES ($1, $2, 'LOA', $3, NOW(), NOW() + ($4::integer * INTERVAL '1 day'))
         RETURNING id, end_date`,
        [interaction.guildId, interaction.user.id, reason, days]
      );
      const request = result.rows[0];
      const embed = new EmbedBuilder()
        .setColor(0xeab308)
        .setTitle(`Leave request #${request.id}`)
        .setDescription(`${interaction.user} requested ${days} day(s) of leave.\n**Reason:** ${reason}\n**Ends:** <t:${Math.floor(new Date(request.end_date).getTime() / 1000)}:F>`)
        .setFooter({ text: `Requester ID: ${interaction.user.id}` });
      await interaction.channel.send({
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`staff-loa:approve:${request.id}`).setLabel("Approve").setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`staff-loa:deny:${request.id}`).setLabel("Deny").setStyle(ButtonStyle.Danger),
        )],
        allowedMentions: { users: [interaction.user.id] },
      }).catch(() => {});
      return interaction.reply({ content: "Your leave request was submitted for manager review.", ephemeral: true });
    }

    const user = interaction.options.getUser("user") || interaction.user;
    if (user.id !== interaction.user.id && !isManager(interaction)) {
      return interaction.reply({ content: "Only managers can view another staff member's status.", ephemeral: true });
    }
    const result = await pool.query(
      `SELECT id, reason, start_date, end_date, status, rejection_reason
       FROM loa_requests WHERE guild_id = $1 AND user_id = $2 AND type = 'LOA'
         AND status IN ('PENDING', 'APPROVED')
       ORDER BY created_at DESC LIMIT 1`,
      [interaction.guildId, user.id]
    );
    const request = result.rows[0];
    if (!request) return interaction.reply({ content: "No active leave request was found.", ephemeral: true });
    return interaction.reply({
      embeds: [new EmbedBuilder()
        .setColor(request.status === "APPROVED" ? 0x22c55e : 0xeab308)
        .setTitle(`Leave status · ${user.username}`)
        .addFields(
          { name: "Status", value: request.status, inline: true },
          { name: "Ends", value: `<t:${Math.floor(new Date(request.end_date).getTime() / 1000)}:F>`, inline: true },
          { name: "Reason", value: request.reason.slice(0, 1000) },
          ...(request.rejection_reason ? [{ name: "Decision note", value: request.rejection_reason.slice(0, 1000) }] : []),
        )],
      ephemeral: true,
    });
  },
};
