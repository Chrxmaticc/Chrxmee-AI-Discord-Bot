const { ContextMenuCommandBuilder, ApplicationCommandType } = require("discord.js");
const profile = require("./view-staff-profile");

module.exports = {
  data: new ContextMenuCommandBuilder()
    .setName("View Staff Profile")
    .setType(ApplicationCommandType.User),
  async execute(interaction) {
    return profile.showProfile(interaction, interaction.targetUser);
  },
};
