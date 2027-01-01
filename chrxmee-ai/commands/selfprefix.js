const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  agree: "<:agreed:1525639597135237131>",
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName("selfprefix")
    .setDescription("set your own personal prefix")
    .addSubcommand(sub =>
      sub.setName("set")
        .setDescription("set your personal prefix")
        .addStringOption(opt => opt.setName("prefix").setDescription("new prefix (max 5 chars)").setRequired(true).setMaxLength(5))
    )
    .addSubcommand(sub =>
      sub.setName("remove")
        .setDescription("remove your personal prefix")
    )
    .addSubcommand(sub =>
      sub.setName("info")
        .setDescription("show your current personal prefix")
    ),

  async execute(interaction) {
    const isButtonSim = interaction.isButton && interaction.isButton();
    if (!isButtonSim) { try { await interaction.deferReply(); } catch {} }

    const pool = interaction.client.pool;
    const userId = interaction.user.id;
    const sub = interaction.options.getSubcommand();

    if (sub === "set") {
      const prefix = interaction.options.getString("prefix");
      await pool.query(
        `INSERT INTO self_prefixes (user_id, prefix) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET prefix = $2`,
        [userId, prefix]
      );
      const embed = new EmbedBuilder()
        .setColor(0x7c7ce0)
        .setTitle(`${E.success} self prefix set`)
        .setDescription(`${E.agree} your personal prefix is now **${prefix}**`)
        .setFooter({ text: "works in every server chromed is in" });
      return interaction.editReply({ embeds: [embed] }).catch(() => interaction.followUp({ embeds: [embed] }));
    }

    if (sub === "remove") {
      await pool.query(`DELETE FROM self_prefixes WHERE user_id = $1`, [userId]);
      const embed = new EmbedBuilder()
        .setColor(0x7c7ce0)
        .setTitle(`${E.success} self prefix removed`)
        .setDescription(`${E.agree} you're back to server prefixes.`);
      return interaction.editReply({ embeds: [embed] }).catch(() => interaction.followUp({ embeds: [embed] }));
    }

    if (sub === "info") {
      const res = await pool.query(`SELECT prefix FROM self_prefixes WHERE user_id = $1`, [userId]);
      const current = res.rows[0]?.prefix || "not set";
      const embed = new EmbedBuilder()
        .setColor(0x7c7ce0)
        .setTitle(`${E.ai} your self prefix`)
        .setDescription(`current: **${current}**`)
        .setFooter({ text: "works in every server chromed is in" });
      return interaction.editReply({ embeds: [embed] }).catch(() => interaction.followUp({ embeds: [embed] }));
    }
  },
};
