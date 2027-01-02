const { SlashCommandBuilder, EmbedBuilder, version: discordJsVersion } = require("discord.js");

const E = {
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  settings: "<:Settings:1525601248278216725>",
  timer: "<:Timer:1559004828733018203>",
  brain: "<:Brain:1560402629014716558>",
};

const ACCENT = 0x7c7ce0;

const MODEL_LABELS = {
  genius: "genius (gpt-oss-120b)",
  speedster: "speedster (gpt-oss-20b)",
  thinker: "thinker (gpt-oss-120b)",
  creative: "creative (qwen 27b)",
  efficient: "efficient (compound-mini)",
  vision: "vision (qwen 27b)",
  agent: "agent (compound)",
};

function truncate(text, max = 100) {
  const str = String(text || "");
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("status")
    .setDescription("check the bot's current state and your settings")
    .setContexts([0, 1, 2])
    .setIntegrationTypes([0, 1]),

  async execute(interaction) {
    const isButtonSim = interaction.isButton && interaction.isButton();
    if (!isButtonSim) {
      try { await interaction.deferReply(); } catch {}
    }

    const client = interaction.client;
    const userId = interaction.user.id;
    const userData = client.memory?.get(userId) || { history: [], model: "genius", customPrompt: "" };

    const modelKey = userData.model || "genius";
    const modelLabel = MODEL_LABELS[modelKey] || MODEL_LABELS.genius;
    const uptimeStr = msToTime(client.uptime || 0);
    const ping = Math.round(client.ws?.ping || 0);
    const serverCount = client.guilds.cache.size;
    const userCount = client.users.cache.size;

    const embed = new EmbedBuilder()
      .setColor(ACCENT)
      .setTitle(`${E.ai} chromed status`)
      .setDescription(`**chromed 2.0** · up **${uptimeStr}** · \`${ping}ms\` ping\n-# live state and your personal ai settings.`)
      .addFields(
        { name: `${E.brain} your model`, value: `\`${modelLabel}\``, inline: true },
        { name: `${E.settings} personality`, value: truncate(userData.customPrompt) || "standard", inline: true },
        { name: "brain size", value: `${userData.history?.length || 0}/30 messages`, inline: true },
        { name: "provider", value: "groq cloud", inline: true },
        { name: `${E.timer} uptime`, value: uptimeStr, inline: true },
        { name: "ping", value: `${ping}ms`, inline: true },
        { name: "servers", value: `${serverCount}`, inline: true },
        { name: "users", value: `${userCount}`, inline: true },
        { name: "discord.js", value: `v${discordJsVersion}`, inline: true }
      )
      .setFooter({ text: "tuff as always · /status" })
      .setTimestamp();

    return interaction.editReply({ embeds: [embed] }).catch(() => interaction.followUp({ embeds: [embed] }).catch(() => {}));
  },
};

function msToTime(ms) {
  if (!ms || ms <= 0) return "0s";
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds) parts.push(`${seconds}s`);
  return parts.join(" ") || "0s";
}
