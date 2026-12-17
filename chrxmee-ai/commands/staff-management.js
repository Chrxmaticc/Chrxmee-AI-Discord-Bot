const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const { isManager, expireLeaveRequests } = require("../cogs/protection/staff");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("staff-management")
    .setDescription("Manage staff activity checks and leave requests")
    .setDMPermission(false)
    .addSubcommandGroup((group) => group.setName("activity-check").setDescription("Manage staff activity checks")
      .addSubcommand((sub) => sub.setName("start").setDescription("Start a staff activity check")
        .addChannelOption((option) => option.setName("channel").setDescription("Channel to post in"))
        .addIntegerOption((option) => option.setName("hours").setDescription("Response time in hours").setMinValue(1).setMaxValue(168))
        .addRoleOption((option) => option.setName("role").setDescription("Role required to respond")))
      .addSubcommand((sub) => sub.setName("view").setDescription("View the active activity check"))
      .addSubcommand((sub) => sub.setName("end").setDescription("End the active activity check")))
    .addSubcommandGroup((group) => group.setName("loa").setDescription("Manage leave requests")
      .addSubcommand((sub) => sub.setName("list").setDescription("List pending leave requests"))),
  async execute(interaction) {
    if (!isManager(interaction)) return interaction.reply({ content: "Manage Server permission is required.", ephemeral: true });
    const pool = interaction.client.pool;
    await expireLeaveRequests(interaction.client, interaction.guildId);
    const group = interaction.options.getSubcommandGroup(false);
    const subcommand = interaction.options.getSubcommand();
    if (group === "loa") {
      const result = await pool.query(
        `SELECT id, user_id, reason, end_date FROM loa_requests
         WHERE guild_id = $1 AND status = 'PENDING' ORDER BY created_at ASC LIMIT 20`,
        [interaction.guildId]
      );
      const body = result.rows.length
        ? result.rows.map((row) => `**#${row.id}** · <@${row.user_id}> · ends <t:${Math.floor(new Date(row.end_date).getTime() / 1000)}:R>\n${row.reason.slice(0, 300)}`).join("\n\n")
        : "No pending leave requests.";
      return interaction.reply({
        embeds: [new EmbedBuilder().setColor(0x7c7ce0).setTitle("Pending leave requests").setDescription(body.slice(0, 4000))],
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    }

    if (subcommand === "end") {
      const active = await pool.query(
        "UPDATE activity_checks SET status = 'ENDED', updated_at = NOW() WHERE guild_id = $1 AND status = 'ACTIVE' RETURNING id, channel_id, message_id",
        [interaction.guildId]
      );
      if (!active.rowCount) return interaction.reply({ content: "There is no active activity check.", ephemeral: true });
      const check = active.rows[0];
      if (check.message_id) {
        const channel = await interaction.guild.channels.fetch(String(check.channel_id)).catch(() => null);
        const message = await channel?.messages.fetch(String(check.message_id)).catch(() => null);
        await message?.edit({ components: [] }).catch(() => {});
      }
      return interaction.reply({ content: "The active activity check has ended.", ephemeral: true });
    }

    await pool.query(
      "UPDATE activity_checks SET status = 'EXPIRED', updated_at = NOW() WHERE guild_id = $1 AND status = 'ACTIVE' AND end_time <= NOW()",
      [interaction.guildId]
    );
    const current = await pool.query(
      "SELECT id, channel_id, end_time FROM activity_checks WHERE guild_id = $1 AND status = 'ACTIVE' AND end_time > NOW() ORDER BY created_at DESC LIMIT 1",
      [interaction.guildId]
    );
    if (subcommand === "view") {
      if (!current.rowCount) return interaction.reply({ content: "There is no active activity check.", ephemeral: true });
      const check = current.rows[0];
      const count = await pool.query("SELECT COUNT(*)::integer AS total FROM activity_check_responses WHERE activity_check_id = $1", [check.id]);
      return interaction.reply({
        embeds: [new EmbedBuilder().setColor(0x3b82f6).setTitle("Active staff activity check")
          .setDescription(`Channel: <#${check.channel_id}>\nEnds: <t:${Math.floor(new Date(check.end_time).getTime() / 1000)}:R>\nResponses: ${count.rows[0].total}`)],
        ephemeral: true,
      });
    }
    if (current.rowCount) return interaction.reply({ content: "An activity check is already active.", ephemeral: true });

    const channel = interaction.options.getChannel("channel") || interaction.channel;
    if (!channel?.isTextBased() || !channel.messages) {
      return interaction.reply({ content: "Choose a text channel for the activity check.", ephemeral: true });
    }
    const role = interaction.options.getRole("role");
    const hours = interaction.options.getInteger("hours") || 24;
    let inserted;
    try {
      inserted = await pool.query(
        `INSERT INTO activity_checks (guild_id, channel_id, end_time, target_roles, initiator_id)
         VALUES ($1, $2, NOW() + ($3::integer * INTERVAL '1 hour'), $4::jsonb, $5)
         RETURNING id, end_time`,
        [interaction.guildId, channel.id, hours, JSON.stringify(role ? [role.id] : []), interaction.user.id]
      );
    } catch (error) {
      if (error.code === "23505") return interaction.reply({ content: "An activity check was started concurrently; try viewing the active check.", ephemeral: true });
      throw error;
    }
    const check = inserted.rows[0];
    const message = await channel.send({
      embeds: [new EmbedBuilder().setColor(0x3b82f6).setTitle("Staff activity check")
        .setDescription(`${role ? `<@&${role.id}>` : "Staff"}, please confirm you are active by responding below.\nThis check ends <t:${Math.floor(new Date(check.end_time).getTime() / 1000)}:R>.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`staff-activity:respond:${check.id}`).setLabel("I am active").setStyle(ButtonStyle.Success),
      )],
      allowedMentions: { roles: role ? [role.id] : [] },
    });
    await pool.query("UPDATE activity_checks SET message_id = $2 WHERE id = $1", [check.id, message.id]);
    return interaction.reply({ content: `Activity check #${check.id} posted in ${channel}.`, ephemeral: true });
  },
};
