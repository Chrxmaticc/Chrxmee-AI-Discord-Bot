const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require("discord.js");
const { getLevel, getPrestigeInfo } = require("../events/xpHelper");

const E = {
  error: "<:no:1530373946795364362>",
  trophy: "<:GiveawayTrophy:1546601598405447749>",
};

const ACCENT = 0x7c7ce0;

module.exports = {
  data: new SlashCommandBuilder()
    .setName("leaderboard")
    .setDescription("view the top xp earners in this server"),

  async execute(interaction) {
    if (!interaction.guild) {
      return interaction.reply({
        content: `${E.error} this command only works in a server.`,
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }

    const pool = interaction.client.pool;
    await interaction.deferReply().catch(() => {});

    const result = await pool.query(
      `SELECT user_id, xp, prestige FROM user_xp WHERE guild_id = $1 ORDER BY xp DESC LIMIT 10`,
      [interaction.guild.id]
    ).catch(() => null);

    if (!result?.rows?.length) {
      const embed = new EmbedBuilder()
        .setColor(ACCENT)
        .setTitle(`${E.trophy} leaderboard`)
        .setDescription("no xp data yet. send a few messages to start the race.");
      return interaction.editReply({ embeds: [embed] }).catch(() => {});
    }

    const lines = await Promise.all(
      result.rows.map(async (row, i) => {
        const user = await interaction.client.users.fetch(row.user_id).catch(() => null);
        const name = user ? user.username : "unknown";
        const level = getLevel(row.xp);
        const prestigeInfo = row.prestige > 0 ? getPrestigeInfo(row.prestige) : null;
        const prestigeTag = prestigeInfo ? ` · ${prestigeInfo.label}` : "";
        return `**${i + 1}.** **${name}** — level **${level}**${prestigeTag} · ${Number(row.xp).toLocaleString()} xp`;
      })
    );

    const embed = new EmbedBuilder()
      .setColor(ACCENT)
      .setTitle(`${E.trophy} ${interaction.guild.name} leaderboard`)
      .setDescription(lines.join("\n"))
      .setFooter({ text: "top 10 xp earners · /leaderboard" })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] }).catch(() => {});
  },
};
