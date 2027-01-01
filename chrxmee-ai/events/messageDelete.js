const protectionStore = require("../cogs/protection/store");

const MAX_SNIPES = 500;

module.exports = {
  name: "messageDelete",
  async execute(message) {
    try {
      if (!message.guild) return;
      if (message.author?.bot) return;

      const client = message.client;
      if (!client.snipes) client.snipes = new Map();

      const attachments = message.attachments?.map?.(att => ({
        name: att.name,
        url: att.url,
        contentType: att.contentType,
        size: att.size,
      })) || [];

      const snipeData = {
        content: message.content || "",
        authorTag: message.author?.tag || "unknown",
        authorId: message.author?.id || null,
        authorAvatar: message.author?.displayAvatarURL?.({ size: 128 }) || null,
        channelId: message.channelId,
        channelName: message.channel?.name || null,
        guildId: message.guildId,
        messageId: message.id || null,
        createdTimestamp: message.createdTimestamp || null,
        timestamp: Date.now(),
        attachments,
        embeds: message.embeds?.length || 0,
        stickers: message.stickers?.size || 0,
      };

      const channelSnipes = client.snipes.get(message.channelId) || [];
      channelSnipes.unshift(snipeData);
      if (channelSnipes.length > MAX_SNIPES) channelSnipes.length = MAX_SNIPES;
      client.snipes.set(message.channelId, channelSnipes);
    } catch (error) {
      console.error("[snipe] failed to store deleted message:", error.message);
    }

    try {
      const contentLength = (message.content || "").length;
      const attachmentCount = message.attachments?.size || 0;
      await protectionStore.logProtection(message.client, message.guild, "message_delete", {
        actorId: message.author?.id,
        channelId: message.channelId,
        details: `Deleted message by ${message.author?.tag || "unknown"} in #${message.channel?.name || "unknown"} (${contentLength} characters, ${attachmentCount} attachment(s)).`,
      });
    } catch (error) {
      console.error("[protection] deleted-message logging failed:", error.message);
    }
  },
};
