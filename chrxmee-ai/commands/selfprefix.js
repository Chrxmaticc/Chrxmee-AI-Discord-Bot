const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  agree: "<:agreed:1525639597135237131>",
  settings: "<:Settings:1525601248278216725>",
};

const OK = 0x57f287;
const ERR = 0xff3b3b;
const COLOR = 0x7c7ce0;

module.exports = {
  data: new SlashCommandBuilder()
    .setName("selfprefix")
    .setDescription("set your own personal prefix that works in every server")
    .addSubcommand((sub) =>
      sub
        .setName("set")
        .setDescription("set your personal prefix")
        .addStringOption((opt) =>
          opt.setName("prefix").setDescription("new prefix (max 5 chars, no spaces)").setRequired(true).setMaxLength(5)
        )
    )
    .addSubcommand((sub) => sub.setName("remove").setDescription("remove your personal prefix"))
    .addSubcommand((sub) => sub.setName("info").setDescription("show your current personal prefix")),

  async execute(interaction) {
    const isButtonSim = interaction.isButton && interaction.isButton();
    if (!isButtonSim) { try { await interaction.deferReply(); } catch {} }

    const pool = interaction.client.pool;
    const userId = interaction.user.id;
    const sub = interaction.options.getSubcommand();

    const send = (embed) => interaction.editReply({ embeds: [embed] })
      .catch(() => interaction.followUp({ embeds: [embed] }));

    if (sub === "set") {
      const raw = interaction.options.getString("prefix");
      const prefix = String(raw || "").trim();
      if (!prefix || /\s/.test(prefix)) {
        return send(new EmbedBuilder()
          .setColor(ERR)
          .setTitle(`${E.error} invalid prefix`)
          .setDescription("prefix can't be empty or contain spaces."));
      }
      await pool.query(
        `INSERT INTO self_prefixes (user_id, prefix) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET prefix = $2`,
        [userId, prefix]
      );
      return send(new EmbedBuilder()
        .setColor(OK)
        .setTitle(`${E.success} self prefix set`)
        .setDescription(`${E.agree} your personal prefix is now **${prefix}**\n-# try \`${prefix}help\` or \`${prefix}alias list\`.`)
        .setFooter({ text: "works in every server chromed is in" }));
    }

    if (sub === "remove") {
      const res = await pool.query(`DELETE FROM self_prefixes WHERE user_id = $1`, [userId]);
      if (res?.rowCount === 0) {
        return send(new EmbedBuilder()
          .setColor(COLOR)
          .setTitle(`${E.settings} no self prefix`)
          .setDescription("you don't have a personal prefix set. add one with `/selfprefix set`."));
      }
      return send(new EmbedBuilder()
        .setColor(OK)
        .setTitle(`${E.success} self prefix removed`)
        .setDescription(`${E.agree} you're back to server prefixes.`)
        .setFooter({ text: "works in every server chromed is in" }));
    }

    if (sub === "info") {
      const res = await pool.query(`SELECT prefix FROM self_prefixes WHERE user_id = $1`, [userId]);
      const current = res.rows[0]?.prefix || null;
      return send(new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(`${E.ai} your self prefix`)
        .setDescription(current
          ? `current: **${current}**\n-# example: \`${current}help\``
          : "not set. add one with `/selfprefix set`.")
        .setFooter({ text: "works in every server chromed is in" }));
    }
  },
};
