// events/musicVoiceState.js
// Clean up music state when Discord removes the bot from voice.

const music = require("../commands/music");

module.exports = {
  name: "voiceStateUpdate",
  async execute(oldState, newState) {
    const client = newState.client || oldState.client;
    if (!client?.user || newState.id !== client.user.id) return;
    if (!oldState.channelId || newState.channelId) return;
    const guildId = newState.guild?.id || oldState.guild?.id;
    if (!guildId) return;
    try {
      await music.handleVoiceLeave(client, guildId);
    } catch (err) {
      console.error("[music] voice leave cleanup failed:", err?.message || err);
    }
  },
};
