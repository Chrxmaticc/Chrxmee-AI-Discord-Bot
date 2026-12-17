const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require("discord.js");
const protectionStore = require("../cogs/protection/store");

const ARRAY_COLUMNS = {
  "protect-user": "ping_protected_users",
  "protect-role": "ping_protected_roles",
  "ignore-user": "ping_ignored_users",
  "ignore-role": "ping_ignored_roles",
  "ignore-channel": "ping_ignored_channels",
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName("pingprotection")
    .setDescription("Protect selected users and roles from unwanted pings")
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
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
      .addUserOption((option) => option.setName("user").setDescription("Filter by user"))),
  async execute(interaction) {
    const pool = interaction.client.pool;
    const guildId = interaction.guildId;
    const subcommand = interaction.options.getSubcommand();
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
    await pool.query("INSERT INTO guild_settings (guild_id) VALUES ($1) ON CONFLICT (guild_id) DO NOTHING", [guildId]);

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
