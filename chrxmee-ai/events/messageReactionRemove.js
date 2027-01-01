const MAX_SNIPES = 500;

module.exports = {
  name: "messageReactionRemove",
  async execute(reaction, user) {
    try {
      if (!reaction.message?.guild) return;
      if (user?.bot) return;

      const client = reaction.message.client;
      if (!client.reactionSnipes) client.reactionSnipes = new Map();

      const reactionData = {
        emoji: reaction.emoji.toString(),
        userTag: user.tag,
        userId: user.id,
        messageContent: reaction.message.content ? reaction.message.content.slice(0, 200) : "*(attachment or embed)*",
        messageId: reaction.message.id,
        channelId: reaction.message.channelId,
        channelName: reaction.message.channel?.name || null,
        guildId: reaction.message.guildId,
        timestamp: Date.now(),
      };

      const channelReactions = client.reactionSnipes.get(reaction.message.channelId) || [];
      channelReactions.unshift(reactionData);
      if (channelReactions.length > MAX_SNIPES) channelReactions.length = MAX_SNIPES;
      client.reactionSnipes.set(reaction.message.channelId, channelReactions);
    } catch (error) {
      console.error("[snipe] failed to store removed reaction:", error.message);
    }
  },
};
