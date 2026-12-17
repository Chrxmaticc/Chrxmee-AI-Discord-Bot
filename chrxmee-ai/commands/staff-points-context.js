const {
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  EmbedBuilder,
} = require("discord.js");

module.exports = {
  data: new ContextMenuCommandBuilder()
    .setName("View Staff Points")
    .setType(ApplicationCommandType.User),
  async execute(interaction) {
    if (!interaction.guildId) {
      return interaction.reply({ content: "This action is only available in a server.", ephemeral: true });
    }
    const result = await interaction.client.pool.query(
      "SELECT points FROM staff_points WHERE guild_id = $1 AND user_id = $2",
      [interaction.guildId, interaction.targetId]
    );
    const points = Number(result.rows[0]?.points || 0);
    return interaction.reply({
      embeds: [new EmbedBuilder()
        .setColor(0x7c7ce0)
        .setTitle("Staff points")
        .setDescription(`${interaction.targetUser} has **${points}** staff points in this server.`)],
      ephemeral: true,
    });
  },
};
