const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  MessageFlags,
} = require("discord.js");
const { stripMassPings } = require("../utils/mentions");

const E = {
  error: "<:no:1530373946795364362>",
};

const TEXT_CHANNEL_TYPES = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
];

module.exports = {
  data: new SlashCommandBuilder()
    .setName("say")
    .setDescription("send a message as chromed")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption((opt) =>
      opt.setName("message").setDescription("what to say").setRequired(true).setMaxLength(2000)
    )
    .addChannelOption((opt) =>
      opt
        .setName("channel")
        .setDescription("where to send it (default: this channel)")
        .setRequired(false)
        .addChannelTypes(...TEXT_CHANNEL_TYPES)
    ),

  async execute(interaction) {
    const isPrefix = Boolean(interaction.isPrefix);
    const fail = (text) => {
      if (isPrefix) return interaction.reply({ content: text }).catch(() => {});
      return interaction.editReply({ content: text }).catch(() => {});
    };

    let allowed = false;
    try {
      allowed = Boolean(
        interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageMessages)
        || interaction.member?.permissions?.has?.(PermissionFlagsBits.ManageMessages)
      );
    } catch {}
    if (!allowed) {
      const content = `${E.error} you need **Manage Messages** to use \`/say\`.`;
      if (isPrefix) return interaction.reply({ content }).catch(() => {});
      return interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    if (!isPrefix) await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    const raw = interaction.options.getString("message") || "";
    const message = stripMassPings(raw).trim();
    const channel = interaction.options.getChannel("channel") || interaction.channel;

    if (!message) return fail(`${E.error} give me a message to say.`);
    if (!channel || typeof channel.send !== "function") {
      return fail(`${E.error} i could not find that channel.`);
    }

    try {
      const me = interaction.guild?.members?.me;
      const perms = typeof channel.permissionsFor === "function" ? channel.permissionsFor(me) : null;
      if (perms && !perms.has(PermissionFlagsBits.SendMessages)) {
        return fail(`${E.error} i do not have permission to send messages in <#${channel.id}>.`);
      }
    } catch {}

    try {
      await channel.send({
        content: message,
        allowedMentions: { parse: ["users"], repliedUser: false },
      });
    } catch (err) {
      return fail(`${E.error} could not send the message: ${String(err?.message || err).slice(0, 180)}`);
    }

    // Stay silent: no public "sent" announcement.
    if (isPrefix) return;
    await interaction.deleteReply().catch(() => {});
  },
};
