const store = require("../cogs/protection/store");
const pingModeration = require("../cogs/protection/moderation");

module.exports = {
  name: "autoModerationActionExecution",
  async execute(execution, client) {
    try {
      if (execution.ruleTriggerType !== 1 || !execution.userId) return;
      const guild = client.guilds.cache.get(execution.guildId);
      if (!guild) return;

      const settings = await store.getGuildSettings(guild.id);
      if (!settings?.ping_protection_enabled) return;

      const match = String(execution.matchedKeyword || "").match(/\d{17,20}/);
      const targetId = match?.[0];
      if (!targetId) return;

      const isProtectedUser = (settings.ping_protected_users || []).includes(targetId);
      const isProtectedRole = (settings.ping_protected_roles || []).includes(targetId);
      if (!isProtectedUser && !isProtectedRole) return;
      if ((settings.ping_ignored_users || []).includes(execution.userId)) return;

      const channelId = execution.channelId || execution.channel?.id || null;
      if ((settings.ping_ignored_channels || []).includes(channelId)) return;
      const member = await guild.members.fetch(execution.userId).catch(() => null);
      if (!member || member.roles.cache.some((role) => (settings.ping_ignored_roles || []).includes(role.id))) return;
      if (isProtectedUser && await store.isProtectionPaused(guild.id, targetId)) return;

      await pingModeration.handleViolation(
        client,
        guild,
        member,
        execution.userId,
        targetId,
        null,
        channelId
      );
    } catch (error) {
      console.error("[ping protection] AutoMod event failed:", error.message);
    }
  },
};
