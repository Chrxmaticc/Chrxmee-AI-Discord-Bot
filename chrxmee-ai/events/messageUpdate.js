const MAX_SNIPES = 500;

module.exports = {
  name: "messageUpdate",
  async execute(oldMessage, newMessage) {
    try {
      if (!oldMessage.guild) return;
      if (oldMessage.author?.bot || newMessage.author?.bot) return;
      if ((oldMessage.content || "") === (newMessage.content || "")) return;

      const client = oldMessage.client;
      if (!client.editSnipes) client.editSnipes = new Map();

      const editData = {
        oldContent: oldMessage.content || "",
        newContent: newMessage.content || "",
        content: newMessage.content || "",
        authorTag: newMessage.author?.tag || oldMessage.author?.tag || "unknown",
        authorId: newMessage.author?.id || oldMessage.author?.id || null,
        authorAvatar: (newMessage.author || oldMessage.author)?.displayAvatarURL?.({ size: 128 }) || null,
        channelId: newMessage.channelId,
        channelName: newMessage.channel?.name || null,
        guildId: newMessage.guildId,
        messageId: newMessage.id || null,
        timestamp: Date.now(),
      };

      const channelEdits = client.editSnipes.get(newMessage.channelId) || [];
      channelEdits.unshift(editData);
      if (channelEdits.length > MAX_SNIPES) channelEdits.length = MAX_SNIPES;
      client.editSnipes.set(newMessage.channelId, channelEdits);
    } catch (error) {
      console.error("[snipe] failed to store edited message:", error.message);
    }
  },
};
