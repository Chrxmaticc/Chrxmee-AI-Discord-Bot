const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require("discord.js");
const records = require("../cogs/protection/records");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("view-moderation-history")
    .setDescription("View ping-protection moderation actions for a member")
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption((option) => option.setName("user").setDescription("Member to inspect").setRequired(true)),
  async execute(interaction) {
    const user = interaction.options.getUser("user");
    const history = await records.fetchModerationHistory(interaction.client, interaction.guildId, user.id);
    const description = history.length
      ? history.map((row) =>
        `**${String(row.details || "Moderation action").slice(0, 500)}** · <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`
      ).join("\n").slice(0, 4000)
      : "No ping-protection moderation records were found for that member.";
    return interaction.reply({
      embeds: [new EmbedBuilder().setColor(0xb91c1c).setTitle(`Moderation history · ${user.username}`).setDescription(description)],
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
  },
};
