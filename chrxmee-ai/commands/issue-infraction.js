const { SlashCommandBuilder } = require("discord.js");
const { isManager } = require("../cogs/protection/staff");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("issue-infraction")
    .setDescription("Record a staff infraction")
    .setDMPermission(false)
    .addUserOption((option) => option.setName("user").setDescription("Staff member").setRequired(true))
    .addStringOption((option) => option.setName("type").setDescription("Infraction type").setRequired(true)
      .addChoices(
        { name: "Warning", value: "warning" },
        { name: "Reprimand", value: "reprimand" },
        { name: "Suspension", value: "suspension" },
      ))
    .addStringOption((option) => option.setName("reason").setDescription("Reason").setRequired(true).setMaxLength(500)),
  async execute(interaction) {
    if (!isManager(interaction)) return interaction.reply({ content: "Manage Server permission is required.", ephemeral: true });
    const user = interaction.options.getUser("user");
    const type = interaction.options.getString("type");
    const reason = interaction.options.getString("reason");
    await interaction.client.pool.query(
      "INSERT INTO staff_infractions (guild_id, user_id, issuer_id, infraction_type, reason) VALUES ($1, $2, $3, $4, $5)",
      [interaction.guildId, user.id, interaction.user.id, type, reason]
    );
    if (type === "suspension") {
      await interaction.client.pool.query(
        "INSERT INTO staff_profiles (guild_id, user_id, activity_status) VALUES ($1, $2, 'SUSPENDED') ON CONFLICT (guild_id, user_id) DO UPDATE SET activity_status = 'SUSPENDED', updated_at = NOW()",
        [interaction.guildId, user.id]
      );
    }
    return interaction.reply({ content: `Recorded a ${type} for ${user}.`, ephemeral: true });
  },
};
