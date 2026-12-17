const { ContextMenuCommandBuilder, ApplicationCommandType } = require("discord.js");
const contextActions = require("./context-actions");
const { isManager } = require("../cogs/protection/staff");

module.exports = {
  data: new ContextMenuCommandBuilder()
    .setName("Issue Staff Infraction")
    .setType(ApplicationCommandType.User),
  async execute(interaction) {
    if (!interaction.guildId) return interaction.reply({ content: "This action is only available in a server.", ephemeral: true });
    if (!isManager(interaction)) return interaction.reply({ content: "Manage Server permission is required.", ephemeral: true });
    return interaction.showModal(contextActions.infractionModal(interaction.targetId));
  },
};
