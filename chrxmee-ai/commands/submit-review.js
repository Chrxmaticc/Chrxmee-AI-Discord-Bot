const { SlashCommandBuilder } = require("discord.js");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("submit-review")
    .setDescription("Submit a review for a staff member")
    .setDMPermission(false)
    .addUserOption((option) => option.setName("user").setDescription("Staff member").setRequired(true))
    .addIntegerOption((option) => option.setName("stars").setDescription("Rating from 1 to 5").setRequired(true).setMinValue(1).setMaxValue(5))
    .addStringOption((option) => option.setName("comment").setDescription("Review comment").setRequired(true).setMaxLength(1000)),
  async execute(interaction) {
    const target = interaction.options.getUser("user");
    const settings = await interaction.client.pool.query("SELECT staff_role_id FROM guild_settings WHERE guild_id = $1", [interaction.guildId]);
    const staffRoleId = settings.rows[0]?.staff_role_id;
    const member = await interaction.guild.members.fetch(target.id).catch(() => null);
    if (!staffRoleId || !member?.roles.cache.has(String(staffRoleId))) {
      return interaction.reply({ content: "Reviews can only be submitted for a member with the configured staff role.", ephemeral: true });
    }
    await interaction.client.pool.query(
      "INSERT INTO staff_reviews (guild_id, staff_user_id, reviewer_id, stars, comment) VALUES ($1, $2, $3, $4, $5)",
      [interaction.guildId, target.id, interaction.user.id, interaction.options.getInteger("stars"), interaction.options.getString("comment")]
    );
    return interaction.reply({ content: `Your review for ${target} has been recorded.`, ephemeral: true });
  },
};
