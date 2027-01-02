const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require("discord.js");
const { buildProgressBar, getPrestigeInfo } = require("../events/xpHelper");

const E = {
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  agree: "<:agreed:1525639597135237131>",
  error: "<:no:1530373946795364362>",
};

const ACCENT = 0x7c7ce0;

module.exports = {
  data: new SlashCommandBuilder()
    .setName("rank")
    .setDescription("check your xp rank or another user's")
    .addUserOption((o) => o.setName("user").setDescription("user to check").setRequired(false)),

  async execute(interaction) {
    const pool = interaction.client.pool;
    const target = interaction.options.getUser("user") || interaction.user;

    if (!interaction.guild) {
      return interaction.reply({
        content: `${E.error} this command only works in a server.`,
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }

    await interaction.deferReply().catch(() => {});

    const result = await pool.query(
      `SELECT xp, level, prestige FROM user_xp WHERE user_id = $1 AND guild_id = $2`,
      [target.id, interaction.guild.id]
    ).catch(() => null);

    if (!result?.rows.length) {
      const embed = new EmbedBuilder()
        .setColor(ACCENT)
        .setAuthor({ name: target.username, iconURL: target.displayAvatarURL({ size: 128 }) })
        .setTitle(`${E.ai} no xp yet`)
        .setDescription(`**${target.username}** has not earned any xp in this server yet. send a few messages to start.`)
        .setFooter({ text: "/rank · keep chatting to level up" });
      return interaction.editReply({ embeds: [embed] }).catch(() => {});
    }

    const { xp, prestige } = result.rows[0];
    const { level, progress, needed, percent, bar } = buildProgressBar(xp);

    let rank = null;
    try {
      const rankResult = await pool.query(
        `SELECT COUNT(*) FROM user_xp WHERE guild_id = $1 AND xp > $2`,
        [interaction.guild.id, xp]
      );
      rank = parseInt(rankResult.rows[0].count, 10) + 1;
    } catch {}

    const prestigeInfo = prestige > 0 ? getPrestigeInfo(prestige) : null;

    const embed = new EmbedBuilder()
      .setColor(prestigeInfo?.color || ACCENT)
      .setAuthor({ name: target.username, iconURL: target.displayAvatarURL({ size: 128 }) })
      .setTitle(`${E.agree} rank`)
      .addFields(
        { name: "server rank", value: rank ? `**#${rank}**` : "unknown", inline: true },
        { name: "level", value: `**${level}**`, inline: true },
        { name: "prestige", value: prestigeInfo ? prestigeInfo.label : "none", inline: true },
        { name: "total xp", value: `${Number(xp).toLocaleString()} xp`, inline: true },
        {
          name: `progress to level ${level + 1}`,
          value: `\`${bar}\` **${percent}%**\n${progress.toLocaleString()} / ${needed.toLocaleString()} xp`,
          inline: false,
        }
      )
      .setFooter({ text: "/rank · keep chatting to level up" })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] }).catch(() => {});
  },
};
