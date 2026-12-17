const { SlashCommandBuilder } = require("discord.js");
const protectionStore = require("../cogs/protection/store");

const cooldowns = new Map();
const MAX_COOLDOWNS = 500;
const COOLDOWN_MS = 60_000;
const PAUSE_MS = 15 * 60_000;

function remember(key, expiresAt) {
  if (cooldowns.size >= MAX_COOLDOWNS && !cooldowns.has(key)) {
    cooldowns.delete(cooldowns.keys().next().value);
  }
  cooldowns.set(key, expiresAt);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("ping-toggle")
    .setDescription("Temporarily pause ping protection for yourself")
    .setDMPermission(false),
  async execute(interaction) {
    const key = `${interaction.guildId}:${interaction.user.id}`;
    const now = Date.now();
    const nextAllowed = cooldowns.get(key) || 0;
    if (nextAllowed > now) {
      return interaction.reply({
        content: `You can change this setting again <t:${Math.ceil(nextAllowed / 1000)}:R>.`,
        ephemeral: true,
      });
    }

    const settings = await protectionStore.getGuildSettings(interaction.guildId);
    if (!settings?.ping_protection_enabled) {
      return interaction.reply({ content: "Ping protection is not enabled in this server.", ephemeral: true });
    }
    const isProtected = (settings.ping_protected_users || []).includes(interaction.user.id) ||
      interaction.member.roles.cache.some((role) => (settings.ping_protected_roles || []).includes(role.id));
    if (!isProtected) {
      return interaction.reply({ content: "You are not on the protected users or roles list.", ephemeral: true });
    }

    const result = await interaction.client.pool.query(
      `INSERT INTO ping_protection_toggles (guild_id, user_id, disabled_until)
       VALUES ($1, $2, $3)
       ON CONFLICT (guild_id, user_id)
       DO UPDATE SET disabled_until = CASE
         WHEN ping_protection_toggles.disabled_until > NOW() THEN NULL
         ELSE EXCLUDED.disabled_until
       END
       RETURNING disabled_until`,
      [interaction.guildId, interaction.user.id, new Date(now + PAUSE_MS)]
    );
    remember(key, now + COOLDOWN_MS);
    const disabledUntil = result.rows[0].disabled_until;
    return interaction.reply({
      content: disabledUntil
        ? `Ping protection paused until <t:${Math.floor(new Date(disabledUntil).getTime() / 1000)}:R>.`
        : "Ping protection is enabled for you again.",
      ephemeral: true,
    });
  },
};
