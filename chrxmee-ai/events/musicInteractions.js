// events/musicInteractions.js
// Persistent DJ control panel and now-playing buttons.

const music = require("../commands/music");

module.exports = {
  name: "interactionCreate",
  async execute(interaction) {
    if (!interaction.isButton()) return;
    if (!String(interaction.customId || "").startsWith("music_ctl:")) return;
    try {
      await music.handleButton(interaction);
    } catch (err) {
      console.error("[music] button handler failed:", err?.message || err);
      const payload = {
        content: "<:no:1530373946795364362> something went wrong. try again.",
        ephemeral: true,
      };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(payload).catch(() => {});
      } else {
        await interaction.reply(payload).catch(() => {});
      }
    }
  },
};
