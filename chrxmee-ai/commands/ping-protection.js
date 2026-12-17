const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, MessageFlags } = require("discord.js");
const protectionStore = require("../cogs/protection/store");

const ARRAY_COLUMNS = {
  "protect-user": "ping_protected_users",
  "protect-role": "ping_protected_roles",
  "ignore-user": "ping_ignored_users",
  "ignore-role": "ping_ignored_roles",
  "ignore-channel": "ping_ignored_channels",
};

const toggleCooldowns = new Map();
const MAX_TOGGLE_COOLDOWNS = 500;
const TOGGLE_COOLDOWN_MS = 60_000;
const TOGGLE_PAUSE_MS = 15 * 60_000;

function rememberToggleCooldown(key, expiresAt) {
  if (toggleCooldowns.size >= MAX_TOGGLE_COOLDOWNS && !toggleCooldowns.has(key)) {
    toggleCooldowns.delete(toggleCooldowns.keys().next().value);
  }
  toggleCooldowns.set(key, expiresAt);
}

async function toggleProtection(interaction) {
  const deferred = await interaction.deferReply({ flags: MessageFlags.Ephemeral }).then(() => true).catch(() => false);
  if (!deferred) return;
  const key = `${interaction.guildId}:${interaction.user.id}`;
  const now = Date.now();
  const nextAllowed = toggleCooldowns.get(key) || 0;
  if (nextAllowed > now) {
    return interaction.editReply({
      content: `You can change this setting again <t:${Math.ceil(nextAllowed / 1000)}:R>.`,
    });
  }
  const settings = await protectionStore.getGuildSettings(interaction.guildId);
  if (!settings?.ping_protection_enabled) {
    return interaction.editReply({ content: "Ping protection is not enabled in this server." });
  }
  const isProtected = (settings.ping_protected_users || []).includes(interaction.user.id) ||
    interaction.member.roles.cache.some((role) => (settings.ping_protected_roles || []).includes(role.id));
  if (!isProtected) {
    return interaction.editReply({ content: "You are not on the protected users or roles list." });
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
    [interaction.guildId, interaction.user.id, new Date(now + TOGGLE_PAUSE_MS)]
  );
  rememberToggleCooldown(key, now + TOGGLE_COOLDOWN_MS);
  const disabledUntil = result.rows[0].disabled_until;
  return interaction.editReply({
    content: disabledUntil
      ? `Ping protection paused until <t:${Math.floor(new Date(disabledUntil).getTime() / 1000)}:R>.`
      : "Ping protection is enabled for you again.",
  });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("pingprotection")
    .setDescription("Protect selected users and roles from unwanted pings")
    .setDMPermission(false)
    .addSubcommand((sub) => sub.setName("enable").setDescription("Enable ping protection"))
    .addSubcommand((sub) => sub.setName("disable").setDescription("Disable ping protection"))
    .addSubcommand((sub) => sub.setName("protect-user").setDescription("Protect a user")
      .addUserOption((option) => option.setName("user").setDescription("User").setRequired(true))
      .addBooleanOption((option) => option.setName("remove").setDescription("Remove protection instead")))
    .addSubcommand((sub) => sub.setName("protect-role").setDescription("Protect a role")
      .addRoleOption((option) => option.setName("role").setDescription("Role").setRequired(true))
      .addBooleanOption((option) => option.setName("remove").setDescription("Remove protection instead")))
    .addSubcommand((sub) => sub.setName("ignore-user").setDescription("Allow a user to ping protected members")
      .addUserOption((option) => option.setName("user").setDescription("User").setRequired(true))
      .addBooleanOption((option) => option.setName("remove").setDescription("Remove from allowlist instead")))
    .addSubcommand((sub) => sub.setName("ignore-role").setDescription("Allow a role to ping protected members")
      .addRoleOption((option) => option.setName("role").setDescription("Role").setRequired(true))
      .addBooleanOption((option) => option.setName("remove").setDescription("Remove from allowlist instead")))
    .addSubcommand((sub) => sub.setName("ignore-channel").setDescription("Ignore protection in a channel")
      .addChannelOption((option) => option.setName("channel").setDescription("Channel").setRequired(true))
      .addBooleanOption((option) => option.setName("remove").setDescription("Remove from ignore list instead")))
    .addSubcommand((sub) => sub.setName("threshold").setDescription("Set the mention count that also triggers a timeout")
      .addIntegerOption((option) => option.setName("count").setDescription("Mention threshold (1–50)").setRequired(true).setMinValue(1).setMaxValue(50)))
    .addSubcommand((sub) => sub.setName("log-channel").setDescription("Set or clear the protection log channel")
      .addChannelOption((option) => option.setName("channel").setDescription("Text channel"))
      .addBooleanOption((option) => option.setName("clear").setDescription("Clear the configured channel")))
    .addSubcommand((sub) => sub.setName("history").setDescription("View recent protected-ping violations")
      .addUserOption((option) => option.setName("user").setDescription("Filter by user")))
    .addSubcommand((sub) => sub.setName("moderation-history").setDescription("View recent ping-protection moderation actions")
      .addUserOption((option) => option.setName("user").setDescription("Filter by user").setRequired(true)))
    .addSubcommand((sub) => sub.setName("panel").setDescription("Open a user's protection history panel")
      .addUserOption((option) => option.setName("user").setDescription("User").setRequired(true)))
    .addSubcommand((sub) => sub.setName("toggle").setDescription("Temporarily pause protection for yourself"))
    .addSubcommandGroup((group) => group.setName("user").setDescription("View a member's ping-protection records")
      .addSubcommand((sub) => sub.setName("history").setDescription("View the member's ping history")
        .addUserOption((option) => option.setName("user").setDescription("Member").setRequired(true)))
      .addSubcommand((sub) => sub.setName("actions-history").setDescription("View the member's moderation actions")
        .addUserOption((option) => option.setName("user").setDescription("Member").setRequired(true)))
      .addSubcommand((sub) => sub.setName("panel").setDescription("Open the member's interactive panel")
        .addUserOption((option) => option.setName("user").setDescription("Member").setRequired(true))))
    .addSubcommandGroup((group) => group.setName("list").setDescription("List protected or whitelisted targets")
      .addSubcommand((sub) => sub.setName("protected").setDescription("List protected users and roles"))
      .addSubcommand((sub) => sub.setName("whitelisted").setDescription("List ignored users, roles and channels")))
    .addSubcommand((sub) => sub.setName("set-rule").setDescription("Set an escalation rule for repeat protected pings")
      .addIntegerOption((option) => option.setName("threshold").setDescription("Ping count to trigger this rule").setRequired(true).setMinValue(1).setMaxValue(100))
      .addStringOption((option) => option.setName("action").setDescription("Moderation action").setRequired(true)
        .addChoices(
          { name: "Timeout", value: "timeout" },
          { name: "Kick", value: "kick" },
          { name: "Ban", value: "ban" },
        ))
      .addIntegerOption((option) => option.setName("duration-minutes").setDescription("Timeout duration; ignored for kick/ban").setMinValue(1).setMaxValue(40320)))
    .addSubcommand((sub) => sub.setName("clear-rules").setDescription("Remove all ping escalation rules"))
    .addSubcommand((sub) => sub.setName("window").setDescription("Set the escalation counting window")
      .addIntegerOption((option) => option.setName("hours").setDescription("Window in hours (1–720)").setRequired(true).setMinValue(1).setMaxValue(720)))
    .addSubcommand((sub) => sub.setName("retention").setDescription("Set ping history retention and leaver handling")
      .addIntegerOption((option) => option.setName("days").setDescription("Retain records for 1–365 days").setRequired(true).setMinValue(1).setMaxValue(365))
      .addBooleanOption((option) => option.setName("retain-leavers").setDescription("Keep history while a user is outside the server"))),
  async execute(interaction) {
    const pool = interaction.client.pool;
    const guildId = interaction.guildId;
    const subcommand = interaction.options.getSubcommand();
    const subcommandGroup = interaction.options.getSubcommandGroup(false);
    if (subcommand === "toggle") {
      return toggleProtection(interaction);
    }
    const canManage = interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ||
      interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
    const canModerate = canManage || interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers);
    if (subcommandGroup === "user" || ["history", "moderation-history"].includes(subcommand)) {
      if (!canModerate) {
        return interaction.reply({ content: "You need Moderate Members permission to view protection history.", ephemeral: true });
      }
    } else if (!canManage) {
      return interaction.reply({ content: "You need Manage Server permission to change ping-protection settings.", ephemeral: true });
    }
    if (subcommandGroup === "user") {
      const target = interaction.options.getUser("user");
      if (subcommand === "panel") {
        const payload = await require("../cogs/protection/panels").render(interaction.client, guildId, target);
        return interaction.reply({ ...payload, ephemeral: true });
      }
      const history = subcommand === "history"
        ? await require("../cogs/protection/records").fetchPingHistory(interaction.client, guildId, target.id)
        : await require("../cogs/protection/records").fetchModerationHistory(interaction.client, guildId, target.id);
      const description = history.length
        ? history.map((row) => {
          const date = `<t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`;
          return subcommand === "history"
            ? `<@${row.actor_id}> pinged <@${row.target_id}>${row.channel_id ? ` in <#${row.channel_id}>` : ""} · ${date}`
            : `<@${row.actor_id}> · ${String(row.details || "Moderation action").slice(0, 500)} · ${date}`;
        }).join("\n").slice(0, 4000)
        : "No records found for that member.";
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setColor(subcommand === "history" ? 0x7c7ce0 : 0xb91c1c)
          .setTitle(subcommand === "history" ? `Ping history · ${target.username}` : `Moderation history · ${target.username}`)
          .setDescription(description)],
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    }
    if (subcommand === "panel") {
      const target = interaction.options.getUser("user");
      const payload = await require("../cogs/protection/panels").render(interaction.client, guildId, target);
      return interaction.reply({ ...payload, ephemeral: true });
    }
    if (subcommandGroup === "list") {
      const settings = await protectionStore.getGuildSettings(guildId);
      const type = subcommand;
      const entries = type === "protected"
        ? [
          ...(settings?.ping_protected_users || []).map((id) => `<@${id}>`),
          ...(settings?.ping_protected_roles || []).map((id) => `<@&${id}>`),
        ]
        : [
          ...(settings?.ping_ignored_users || []).map((id) => `<@${id}>`),
          ...(settings?.ping_ignored_roles || []).map((id) => `<@&${id}>`),
          ...(settings?.ping_ignored_channels || []).map((id) => `<#${id}>`),
        ];
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setColor(0x7c7ce0)
          .setTitle(type === "protected" ? "Protected targets" : "Ping-protection allowlist")
          .setDescription(entries.length ? entries.join("\n").slice(0, 4000) : "No entries configured.")],
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    }
    if (subcommand === "history") {
      const user = interaction.options.getUser("user");
      const result = await pool.query(
        `SELECT actor_id, target_id, channel_id, created_at FROM ping_history
         WHERE guild_id = $1 AND ($2::bigint IS NULL OR actor_id = $2)
         ORDER BY created_at DESC LIMIT 10`,
        [guildId, user?.id || null]
      );
      const description = result.rows.length
        ? result.rows.map((row) => `<@${row.actor_id}> → <@${row.target_id}> in <#${row.channel_id}> · <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`).join("\n")
        : "No ping violations found.";
      return interaction.reply({
        embeds: [new EmbedBuilder().setColor(0x7c7ce0).setTitle("Ping protection history").setDescription(description)],
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    }
    if (subcommand === "moderation-history") {
      const user = interaction.options.getUser("user");
      const rows = await require("../cogs/protection/records").fetchModerationHistory(
        interaction.client, guildId, user.id
      );
      const description = rows.length
        ? rows.map((row) =>
          `<@${row.actor_id}> · ${String(row.details || "Moderation action").slice(0, 500)} · <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`
        ).join("\n").slice(0, 4000)
        : "No ping-protection moderation actions found.";
      return interaction.reply({
        embeds: [new EmbedBuilder().setColor(0xb91c1c).setTitle("Ping-protection moderation history").setDescription(description)],
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    }
    await pool.query("INSERT INTO guild_settings (guild_id) VALUES ($1) ON CONFLICT (guild_id) DO NOTHING", [guildId]);

    if (subcommand === "set-rule") {
      const threshold = interaction.options.getInteger("threshold");
      const action = interaction.options.getString("action");
      const duration = interaction.options.getInteger("duration-minutes") || 1;
      protectionStore.invalidateGuildSettings(guildId);
      const current = await protectionStore.getGuildSettings(guildId);
      const rules = Array.isArray(current?.ping_moderation_rules) ? current.ping_moderation_rules : [];
      const next = rules.filter((rule) => Number(rule.threshold) !== threshold);
      next.push({ threshold, action, duration_ms: duration * 60_000 });
      next.sort((left, right) => left.threshold - right.threshold);
      await pool.query("UPDATE guild_settings SET ping_moderation_rules = $2::jsonb WHERE guild_id = $1", [guildId, JSON.stringify(next.slice(-20))]);
      protectionStore.invalidateGuildSettings(guildId);
      return interaction.reply({ content: `${action} escalation set for ${threshold} protected pings.`, ephemeral: true });
    }
    if (subcommand === "clear-rules") {
      await pool.query("UPDATE guild_settings SET ping_moderation_rules = '[]'::jsonb WHERE guild_id = $1", [guildId]);
      protectionStore.invalidateGuildSettings(guildId);
      return interaction.reply({ content: "Ping escalation rules cleared.", ephemeral: true });
    }
    if (subcommand === "window") {
      const hours = interaction.options.getInteger("hours");
      await pool.query("UPDATE guild_settings SET ping_moderation_window_hours = $2 WHERE guild_id = $1", [guildId, hours]);
      protectionStore.invalidateGuildSettings(guildId);
      return interaction.reply({ content: `Escalation window set to ${hours} hours.`, ephemeral: true });
    }
    if (subcommand === "retention") {
      const days = interaction.options.getInteger("days");
      const retainLeavers = interaction.options.getBoolean("retain-leavers");
      await pool.query(
        `UPDATE guild_settings
         SET ping_history_retention_days = $2,
             ping_retain_leaver_history = COALESCE($3, ping_retain_leaver_history)
         WHERE guild_id = $1`,
        [guildId, days, retainLeavers]
      );
      protectionStore.invalidateGuildSettings(guildId);
      return interaction.reply({ content: `Ping-history retention set to ${days} days.`, ephemeral: true });
    }

    if (subcommand === "enable" || subcommand === "disable") {
      await pool.query("UPDATE guild_settings SET ping_protection_enabled = $2 WHERE guild_id = $1", [guildId, subcommand === "enable"]);
      protectionStore.invalidateGuildSettings(guildId);
      return interaction.reply({ content: `Ping protection ${subcommand === "enable" ? "enabled" : "disabled"}.`, ephemeral: true });
    }
    if (subcommand === "threshold") {
      const count = interaction.options.getInteger("count");
      await pool.query("UPDATE guild_settings SET ping_max_mentions = $2 WHERE guild_id = $1", [guildId, count]);
      protectionStore.invalidateGuildSettings(guildId);
      return interaction.reply({ content: `Ping timeout threshold set to **${count}** mentions.`, ephemeral: true });
    }
    if (subcommand === "log-channel") {
      const channel = interaction.options.getChannel("channel");
      const clear = interaction.options.getBoolean("clear");
      await pool.query("UPDATE guild_settings SET log_channel_id = $2 WHERE guild_id = $1", [guildId, clear ? null : channel?.id || null]);
      protectionStore.invalidateGuildSettings(guildId);
      return interaction.reply({ content: clear || !channel ? "Protection log channel cleared." : `Protection logs will be sent to ${channel}.`, ephemeral: true });
    }

    const column = ARRAY_COLUMNS[subcommand];
    const target = subcommand.endsWith("user")
      ? interaction.options.getUser("user")
      : subcommand.endsWith("role")
        ? interaction.options.getRole("role")
        : interaction.options.getChannel("channel");
    const remove = interaction.options.getBoolean("remove") || false;
    await pool.query(
      `UPDATE guild_settings
       SET ${column} = CASE
         WHEN $3::boolean THEN COALESCE(${column}, '[]'::jsonb) - $2::text
         ELSE CASE WHEN COALESCE(${column}, '[]'::jsonb) ? $2::text
           THEN ${column}
           ELSE COALESCE(${column}, '[]'::jsonb) || to_jsonb($2::text) END
       END
       WHERE guild_id = $1`,
      [guildId, target.id, remove]
    );
    protectionStore.invalidateGuildSettings(guildId);
    return interaction.reply({ content: `${target} ${remove ? "removed from" : "added to"} ${subcommand.startsWith("protect") ? "the protected list" : "the ping allowlist"}.`, ephemeral: true });
  },
};
