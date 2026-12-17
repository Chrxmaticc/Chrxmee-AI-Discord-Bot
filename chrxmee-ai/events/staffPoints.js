const store = require("../cogs/protection/store");

const cooldowns = new Map();
const MAX_COOLDOWNS = 500;

function setCooldown(key, expiresAt) {
  if (cooldowns.size >= MAX_COOLDOWNS && !cooldowns.has(key)) {
    cooldowns.delete(cooldowns.keys().next().value);
  }
  cooldowns.set(key, expiresAt);
}

module.exports = {
  name: "messageCreate",
  async execute(message) {
    if (!message.guild || message.author.bot || !message.member) return;
    try {
      const settings = await store.getGuildSettings(message.guild.id);
      if (!settings?.staff_role_id || !message.member.roles.cache.has(String(settings.staff_role_id))) return;
      const cooldown = Math.max(0, Math.min(Number(settings.staff_cooldown_sec) || 0, 86400)) * 1000;
      const key = `${message.guild.id}:${message.author.id}`;
      const now = Date.now();
      if ((cooldowns.get(key) || 0) > now) return;
      setCooldown(key, now + cooldown);
      await store.addStaffPoints(message.guild.id, message.author.id, Math.max(0, Number(settings.points_per_msg) || 0));
    } catch (error) {
      console.error("[staff points] message award failed:", error.message);
    }
  },
};
