const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require("discord.js");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  settings: "<:Settings:1525601248278216725>",
  agree: "<:agreed:1525639597135237131>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
};

const COLOR = 0x7c7ce0;
const OK = 0x57f287;
const ERR = 0xff3b3b;

function isAdmin(interaction) {
  try {
    return Boolean(
      interaction.memberPermissions?.has?.(PermissionFlagsBits.Administrator)
      || interaction.member?.permissions?.has?.(PermissionFlagsBits.Administrator)
    );
  } catch {
    return false;
  }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("prefix")
    .setDescription("change the bot's prefix for this server")
    .addSubcommand((sub) =>
      sub
        .setName("set")
        .setDescription("set a new prefix")
        .addStringOption((opt) =>
          opt
            .setName("prefix")
            .setDescription("new prefix (e.g. C!)")
            .setRequired(true)
            .setMaxLength(10)
        )
    )
    .addSubcommand((sub) => sub.setName("reset").setDescription("reset prefix to default !"))
    .addSubcommand((sub) => sub.setName("view").setDescription("show current prefix")),

  async execute(interaction, client) {
    const pool = client?.pool || interaction.client?.pool;
    const guildId = interaction.guildId || interaction.guild?.id;

    if (!isAdmin(interaction)) {
      return interaction.reply({ content: `${E.error} you need **Administrator** permission to change the prefix.`, flags: 64 });
    }
    if (!pool || !guildId) {
      return interaction.reply({ content: `${E.error} this command only works in a server.`, flags: 64 });
    }

    const sub = interaction.options.getSubcommand();

    if (sub === "set") {
      const raw = interaction.options.getString("prefix");
      const newPrefix = String(raw || "").trim();
      if (!newPrefix) {
        return interaction.reply({ content: `${E.error} prefix can't be empty.`, flags: 64 });
      }
      await pool.query(
        `INSERT INTO guild_settings (guild_id, prefix) VALUES ($1, $2)
         ON CONFLICT (guild_id) DO UPDATE SET prefix = $2`,
        [guildId, newPrefix]
      );
      const embed = new EmbedBuilder()
        .setColor(OK)
        .setTitle(`${E.success} prefix updated`)
        .setDescription(`the server prefix is now **${newPrefix}**\n-# try \`${newPrefix}help\` or \`${newPrefix}alias list\`.`)
        .setFooter({ text: "server prefix · /prefix reset to go back" });
      return interaction.reply({ embeds: [embed] });
    }

    if (sub === "reset") {
      await pool.query(`UPDATE guild_settings SET prefix = '!' WHERE guild_id = $1`, [guildId]);
      const embed = new EmbedBuilder()
        .setColor(OK)
        .setTitle(`${E.success} prefix reset`)
        .setDescription("the server prefix is back to **!**\n-# try `!help` or `!alias list`.")
        .setFooter({ text: "server prefix" });
      return interaction.reply({ embeds: [embed] });
    }

    if (sub === "view") {
      const res = await pool.query(`SELECT prefix FROM guild_settings WHERE guild_id = $1`, [guildId]);
      const prefix = res.rows[0]?.prefix || "!";
      const embed = new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(`${E.settings} server prefix`)
        .setDescription(`current prefix: **${prefix}**\n-# example: \`${prefix}help\``)
        .setFooter({ text: "change it with /prefix set" });
      return interaction.reply({ embeds: [embed] });
    }

    return interaction.reply({ content: `${E.error} unknown subcommand.`, flags: 64 });
  },
};
