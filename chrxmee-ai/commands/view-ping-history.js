const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require("discord.js");
const records = require("../cogs/protection/records");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("view-ping-history")
    .setDescription("View recent protected-ping history for a member")
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption((option) => option.setName("user").setDescription("Member to inspect").setRequired(true)),
  async execute(interaction) {
    const user = interaction.options.getUser("user");
    const history = await records.fetchPingHistory(interaction.client, interaction.guildId, user.id);
    const description = history.length
      ? history.map((row) =>
        `<@${row.actor_id}> pinged <@${row.target_id}>${row.channel_id ? ` in <#${row.channel_id}>` : ""} · <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`
      ).join("\n").slice(0, 4000)
      : "No ping-history records were found for that member.";
    return interaction.reply({
      embeds: [new EmbedBuilder().setColor(0x7c7ce0).setTitle(`Ping history · ${user.username}`).setDescription(description)],
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
  },
};
