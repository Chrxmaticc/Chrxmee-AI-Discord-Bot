const { SlashCommandBuilder, MessageFlags } = require("discord.js");

// Links a Discord account to a Chromed website account so the website can use the bot for
// that user (check servers they are in, DM them, run admin commands where they are admin).
// The website shows the code in Apps -> Discord. This command calls the website with the
// shared DISCORD_BRIDGE_SECRET.

function webBase() {
  return String(process.env.CHROMED_WEB_URL || process.env.WEBSITE_URL || process.env.APP_URL || "")
    .trim()
    .replace(/\/+$/, "");
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("link")
    .setDescription("link your discord account to your chromed website account")
    .setContexts([0, 1, 2])
    .setIntegrationTypes([0, 1])
    .addStringOption((option) =>
      option.setName("code").setDescription("the link code from chromed website -> apps").setRequired(true)
    ),

  async execute(interaction) {
    const code = interaction.options.getString("code");
    const base = webBase();
    const secret = String(process.env.DISCORD_BRIDGE_SECRET || "");

    if (!base || !secret) {
      return interaction.reply({
        content: "the website link is not set up yet. the bot owner needs CHROMED_WEB_URL and DISCORD_BRIDGE_SECRET on the bot, and DISCORD_BOT_URL plus the same DISCORD_BRIDGE_SECRET on the website.",
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    try {
      const res = await fetch(`${base}/api/discord/link`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-chromed-secret": secret },
        body: JSON.stringify({
          code,
          id: interaction.user.id,
          username: interaction.user.username,
          globalName: interaction.user.globalName || "",
          avatar: interaction.user.displayAvatarURL ? interaction.user.displayAvatarURL({ size: 128 }) : "",
        }),
        signal: AbortSignal.timeout(10000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        return interaction.editReply({
          content: `couldn't link: ${data.error || `the website answered with HTTP ${res.status}`}`,
        }).catch(() => {});
      }
      return interaction.editReply({
        content: `linked. @${interaction.user.username} is now connected to your chromed account${data.user ? ` (${data.user})` : ""}. go back to the website and say "hey, check out <invite>" or "dm me and say hi".`,
      }).catch(() => {});
    } catch (err) {
      return interaction.editReply({
        content: `couldn't reach the website: ${String(err?.message || err).slice(0, 150)}`,
      }).catch(() => {});
    }
  },
};
