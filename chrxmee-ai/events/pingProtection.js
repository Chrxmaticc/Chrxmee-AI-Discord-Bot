const store = require("../cogs/protection/store");
const pingModeration = require("../cogs/protection/moderation");

const violationCooldowns = new Map();
const MAX_COOLDOWNS = 500;

function setCooldown(key, until) {
  if (violationCooldowns.size >= MAX_COOLDOWNS && !violationCooldowns.has(key)) {
    violationCooldowns.delete(violationCooldowns.keys().next().value);
  }
  violationCooldowns.set(key, until);
}

module.exports = {
  name: "messageCreate",
  async execute(message) {
    if (!message.guild || message.author.bot || !message.member) return;
    const client = message.client;
    try {
      const settings = await store.getGuildSettings(message.guild.id);
      if (!settings?.ping_protection_enabled) return;
      if ((settings.ping_ignored_channels || []).includes(message.channelId)) return;
      const hasIgnoredRole = message.member.roles.cache.some((role) =>
        (settings.ping_ignored_roles || []).includes(role.id)
      );
      if ((settings.ping_ignored_users || []).includes(message.author.id) || hasIgnoredRole) return;

      const protectedUsers = new Set(settings.ping_protected_users || []);
      const protectedRoles = new Set(settings.ping_protected_roles || []);
      const protectedMember = message.mentions.members.find((member) =>
        member.roles.cache.some((role) => protectedRoles.has(role.id))
      );
      const target = message.mentions.users.find((user) => protectedUsers.has(user.id)) ||
        protectedMember?.user ||
        message.mentions.roles.find((role) => protectedRoles.has(role.id));
      if (!target) return;
      if (target.username && await store.isProtectionPaused(message.guild.id, target.id)) return;

      const key = `${message.guild.id}:${message.author.id}`;
      const shouldNotify = (violationCooldowns.get(key) || 0) <= Date.now();
      if (shouldNotify) setCooldown(key, Date.now() + 5000);
      await message.delete().catch(() => {});
      await pingModeration.handleViolation(
        client,
        message.guild,
        message.member,
        message.author.id,
        target.id,
        message.id,
        message.channelId
      );
      await store.logProtection(client, message.guild, "protected_ping", {
        actorId: message.author.id,
        targetId: target.id,
        channelId: message.channelId,
        details: `Deleted a message that pinged protected ${target.username ? "user" : "role"} ${target}.`,
      });

      const maxMentions = Math.max(1, Math.min(Number(settings.ping_max_mentions) || 5, 50));
      if (message.mentions.users.size + message.mentions.roles.size >= maxMentions) {
        await message.member.timeout(60_000, "Ping protection: mention threshold exceeded").catch(() => {});
      }
      if (shouldNotify && message.channel?.isTextBased()) {
        const warning = await message.channel.send({
          content: `${message.author}, that mention is protected.`,
          allowedMentions: { users: [message.author.id] },
        }).catch(() => null);
        if (warning) setTimeout(() => warning.delete().catch(() => {}), 5000);
      }
    } catch (error) {
      console.error("[ping protection] message handling failed:", error.message);
    }
  },
};
