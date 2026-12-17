const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require("discord.js");
const store = require("../cogs/protection/store");

function canManage(interaction) {
  return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("staffpoints")
    .setDescription("View and manage staff activity points")
    .setDMPermission(false)
    .addSubcommand((sub) => sub.setName("leaderboard").setDescription("Show the staff points leaderboard"))
    .addSubcommand((sub) => sub.setName("give").setDescription("Give points to a staff member")
      .addUserOption((option) => option.setName("user").setDescription("Staff member").setRequired(true))
      .addIntegerOption((option) => option.setName("amount").setDescription("Points to add").setRequired(true).setMinValue(1).setMaxValue(100000)))
    .addSubcommand((sub) => sub.setName("reset").setDescription("Reset a staff member's points")
      .addUserOption((option) => option.setName("user").setDescription("Staff member").setRequired(true)))
    .addSubcommand((sub) => sub.setName("configure").setDescription("Configure staff points")
      .addRoleOption((option) => option.setName("role").setDescription("Staff role"))
      .addIntegerOption((option) => option.setName("points_per_msg").setDescription("Points per eligible message").setMinValue(0).setMaxValue(100))
      .addIntegerOption((option) => option.setName("points_per_mod").setDescription("Points per moderation action").setMinValue(0).setMaxValue(100))
      .addIntegerOption((option) => option.setName("cooldown").setDescription("Message award cooldown in seconds").setMinValue(0).setMaxValue(86400))),
  async execute(interaction) {
    const subcommand = interaction.options.getSubcommand();
    const guildId = interaction.guildId;
    const pool = interaction.client.pool;

    if (subcommand === "leaderboard") {
      const { rows } = await pool.query(
        `SELECT user_id, points FROM staff_points
         WHERE guild_id = $1 AND points > 0
         ORDER BY points DESC, updated_at ASC LIMIT 10`,
        [guildId]
      );
      const description = rows.length
        ? rows.map((row, index) => `**${index + 1}.** <@${row.user_id}> — **${row.points}**`).join("\n")
        : "No staff points have been earned yet.";
      return interaction.reply({
        embeds: [new EmbedBuilder().setColor(0x7c7ce0).setTitle("Staff points leaderboard").setDescription(description)],
      });
    }

    if (!canManage(interaction)) {
      return interaction.reply({ content: "You need **Manage Server** to manage staff points.", ephemeral: true });
    }

    if (subcommand === "configure") {
      const role = interaction.options.getRole("role");
      const msg = interaction.options.getInteger("points_per_msg");
      const mod = interaction.options.getInteger("points_per_mod");
      const cooldown = interaction.options.getInteger("cooldown");
      if (!role && msg === null && mod === null && cooldown === null) {
        return interaction.reply({ content: "Provide at least one setting to update.", ephemeral: true });
      }
      await pool.query(
        `INSERT INTO guild_settings (guild_id) VALUES ($1) ON CONFLICT (guild_id) DO NOTHING`,
        [guildId]
      );
      const updates = [];
      const values = [guildId];
      for (const [column, value] of [
        ["staff_role_id", role?.id],
        ["points_per_msg", msg],
        ["points_per_mod", mod],
        ["staff_cooldown_sec", cooldown],
      ]) {
        if (value === undefined || value === null) continue;
        values.push(value);
        updates.push(`${column} = $${values.length}`);
      }
      await pool.query(`UPDATE guild_settings SET ${updates.join(", ")} WHERE guild_id = $1`, values);
      store.invalidateGuildSettings(guildId);
      return interaction.reply({ content: "Staff points settings updated.", ephemeral: true });
    }

    const user = interaction.options.getUser("user");
    if (subcommand === "give") {
      const amount = interaction.options.getInteger("amount");
      await store.addStaffPoints(guildId, user.id, amount);
      return interaction.reply({ content: `Added **${amount}** staff points to ${user}.`, ephemeral: true });
    }

    await pool.query(
      `INSERT INTO staff_points (guild_id, user_id, points) VALUES ($1, $2, 0)
       ON CONFLICT (guild_id, user_id) DO UPDATE SET points = 0, updated_at = NOW()`,
      [guildId, user.id]
    );
    return interaction.reply({ content: `Reset ${user}'s staff points.`, ephemeral: true });
  },
};
