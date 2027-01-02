// commands/antinuke.js
const {
  SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType,
} = require("discord.js");

const {
  E, COLORS, PUNISHMENTS,
  DEFAULT_THRESHOLDS, DEFAULT_WINDOWS, defaultSettings,
  store, tracker, engine, raidmode,
} = require("../cogs/antinuke");

const ACTION_KEYS = Object.keys(DEFAULT_THRESHOLDS);
const PUNISHMENT_CHOICES = Object.entries(PUNISHMENTS)
  .sort((a, b) => a[1].order - b[1].order)
  .map(([value, info]) => ({ name: info.label, value }));

async function reply(interaction, embed) {
  const payload = { embeds: [embed] };
  if (interaction.deferred || interaction.replied) return interaction.editReply(payload).catch(() => {});
  return interaction.reply(payload).catch(() => {});
}

function aEmbed(title, desc, color = COLORS.antinuke) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(desc).setFooter({ text: "chromed · antinuke" });
}

function gateOwner(interaction) {
  if (interaction.guild.ownerId === interaction.user.id) return true;
  if (interaction.member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  reply(interaction, aEmbed(`${E.error} nope`, "only the **server owner** or an **administrator** can run this.", COLORS.error));
  return false;
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec >= 3600) return `${Math.round((sec / 3600) * 10) / 10}h`;
  if (sec >= 60) return `${Math.round((sec / 60) * 10) / 10}m`;
  return `${sec}s`;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("antinuke")
    .setDescription("protect your server from mass destruction")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)

    .addSubcommand((s) => s
      .setName("enable")
      .setDescription("turn antinuke on (live right away)")
      .addBooleanOption((o) => o.setName("safe_mode").setDescription("observe only for a while instead of punishing (default off)").setRequired(false))
      .addIntegerOption((o) => o.setName("safe_mode_minutes").setDescription("how long safe mode lasts (default 60)").setRequired(false).setMinValue(1).setMaxValue(10080))
    )
    .addSubcommand((s) => s.setName("disable").setDescription("turn antinuke off"))
    .addSubcommand((s) => s.setName("status").setDescription("show current config + recent detections"))

    .addSubcommand((s) => s
      .setName("punishment")
      .setDescription("set the default punishment mode")
      .addStringOption((o) => o.setName("mode").setDescription("what to do on trigger").setRequired(true)
        .addChoices(...PUNISHMENT_CHOICES))
    )

    .addSubcommand((s) => s
      .setName("mode")
      .setDescription("set normal or dry-run mode")
      .addStringOption((o) => o.setName("mode").setDescription("dry-run = detect but never punish").setRequired(true)
        .addChoices(
          { name: "normal (enforce)", value: "normal" },
          { name: "dry-run (observe only)", value: "dry-run" },
        ))
    )

    .addSubcommand((s) => s
      .setName("log-channel")
      .setDescription("where antinuke alerts go")
      .addChannelOption((o) => o.setName("channel").setDescription("channel (omit to clear)").setRequired(false))
    )

    .addSubcommand((s) => s
      .setName("notify")
      .setDescription("toggle DM notifications")
      .addStringOption((o) => o.setName("who").setDescription("who to DM").setRequired(true)
        .addChoices(
          { name: "server owner", value: "owner" },
          { name: "executor (the punished user)", value: "executor" },
        ))
      .addBooleanOption((o) => o.setName("enabled").setDescription("on/off").setRequired(true))
    )

    .addSubcommand((s) => s
      .setName("auto-panic")
      .setDescription("auto-snapshot before punishing")
      .addBooleanOption((o) => o.setName("enabled").setDescription("on/off").setRequired(true))
    )
    .addSubcommand((s) => s
      .setName("auto-restore")
      .setDescription("auto-restore after punishing (dangerous)")
      .addBooleanOption((o) => o.setName("enabled").setDescription("on/off").setRequired(true))
    )

    .addSubcommand((s) => s
      .setName("threshold")
      .setDescription("tune a detection threshold")
      .addStringOption((o) => o.setName("action").setDescription("which action").setRequired(true).setAutocomplete(true))
      .addIntegerOption((o) => o.setName("count").setDescription("trigger at N in window").setRequired(true).setMinValue(1).setMaxValue(100))
      .addIntegerOption((o) => o.setName("window_seconds").setDescription("window size in seconds (default 10)").setRequired(false).setMinValue(1).setMaxValue(600))
    )
    .addSubcommand((s) => s.setName("reset-thresholds").setDescription("restore all thresholds to defaults"))

    .addSubcommand((s) => s
      .setName("ignore-channel")
      .setDescription("skip antinuke in a channel (add or remove)")
      .addChannelOption((o) => o.setName("channel").setDescription("channel").setRequired(true))
      .addBooleanOption((o) => o.setName("remove").setDescription("remove instead of add").setRequired(false))
    )

    .addSubcommand((s) => s
      .setName("raid-mode")
      .setDescription("toggle raid detection + auto-lockdown")
      .addBooleanOption((o) => o.setName("enabled").setDescription("on/off").setRequired(true))
    )
    .addSubcommand((s) => s
      .setName("raid-threshold")
      .setDescription("joins per minute to trigger lockdown")
      .addIntegerOption((o) => o.setName("count").setDescription("joins/min").setRequired(true).setMinValue(2).setMaxValue(200))
    )
    .addSubcommand((s) => s
      .setName("lockdown")
      .setDescription("manually lock down the server")
      .addStringOption((o) => o.setName("reason").setDescription("reason").setRequired(false))
    )
    .addSubcommand((s) => s.setName("unlock").setDescription("lift lockdown"))

    .addSubcommandGroup((g) => g
      .setName("settings")
      .setDescription("deep tuning: safe mode, per-action punishments, burst and slow-nuke detection")
      .addSubcommand((s) => s
        .setName("safe-mode")
        .setDescription("observe only without punishing for a chosen time")
        .addBooleanOption((o) => o.setName("enabled").setDescription("on/off").setRequired(true))
        .addIntegerOption((o) => o.setName("duration_minutes").setDescription("how long it lasts (default 60)").setRequired(false).setMinValue(1).setMaxValue(10080))
      )
      .addSubcommand((s) => s
        .setName("action-punishment")
        .setDescription("set a different punishment for one action")
        .addStringOption((o) => o.setName("action").setDescription("which action").setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName("mode").setDescription("punishment for this action").setRequired(true)
          .addChoices({ name: "default (use server punishment)", value: "default" }, ...PUNISHMENT_CHOICES))
      )
      .addSubcommand((s) => s
        .setName("quarantine-role")
        .setDescription("set the lock role used by the quarantine punishment")
        .addRoleOption((o) => o.setName("role").setDescription("lock role (omit to clear)").setRequired(false))
      )
      .addSubcommand((s) => s
        .setName("escalation")
        .setDescription("upgrade punishment for repeat offenders")
        .addBooleanOption((o) => o.setName("enabled").setDescription("on/off").setRequired(true))
        .addIntegerOption((o) => o.setName("window_hours").setDescription("repeat window in hours (default 24)").setRequired(false).setMinValue(1).setMaxValue(168))
      )
      .addSubcommand((s) => s
        .setName("rate-spike")
        .setDescription("server-wide burst detection before audit logs load")
        .addBooleanOption((o) => o.setName("enabled").setDescription("on/off").setRequired(true))
        .addIntegerOption((o) => o.setName("count").setDescription("burst size (default 20)").setRequired(false).setMinValue(2).setMaxValue(100))
        .addIntegerOption((o) => o.setName("window_seconds").setDescription("burst window in seconds (default 3)").setRequired(false).setMinValue(1).setMaxValue(60))
      )
      .addSubcommand((s) => s
        .setName("long-window")
        .setDescription("catch slow nukes over a longer window")
        .addBooleanOption((o) => o.setName("enabled").setDescription("on/off").setRequired(true))
        .addIntegerOption((o) => o.setName("multiplier").setDescription("trigger at threshold × this (default 4)").setRequired(false).setMinValue(1).setMaxValue(50))
        .addIntegerOption((o) => o.setName("window_seconds").setDescription("long window in seconds (default 300)").setRequired(false).setMinValue(10).setMaxValue(3600))
      )
      .addSubcommand((s) => s
        .setName("ignore-action")
        .setDescription("skip a detection action entirely (add or remove)")
        .addStringOption((o) => o.setName("action").setDescription("which action").setRequired(true).setAutocomplete(true))
        .addBooleanOption((o) => o.setName("remove").setDescription("remove instead of add").setRequired(false))
      )
    )

    .addSubcommandGroup((g) => g
      .setName("whitelist")
      .setDescription("manage who bypasses antinuke")
      .addSubcommand((s) => s
        .setName("add")
        .setDescription("add a user/role/bot to the whitelist")
        .addMentionableOption((o) => o.setName("target").setDescription("user, role, or bot").setRequired(true))
      )
      .addSubcommand((s) => s
        .setName("remove")
        .setDescription("remove from whitelist")
        .addMentionableOption((o) => o.setName("target").setDescription("user, role, or bot").setRequired(true))
      )
      .addSubcommand((s) => s.setName("list").setDescription("show the whitelist"))
      .addSubcommand((s) => s.setName("clear").setDescription("wipe the whitelist"))
    )

    .addSubcommandGroup((g) => g
      .setName("trust")
      .setDescription("cross-guild ban sharing")
      .addSubcommand((s) => s
        .setName("add")
        .setDescription("trust another guild")
        .addStringOption((o) => o.setName("guild_id").setDescription("guild id").setRequired(true))
        .addBooleanOption((o) => o.setName("share_bans").setDescription("share OUR bans with them").setRequired(false))
        .addBooleanOption((o) => o.setName("accept_bans").setDescription("accept THEIR bans here").setRequired(false))
      )
      .addSubcommand((s) => s
        .setName("remove")
        .setDescription("stop trusting a guild")
        .addStringOption((o) => o.setName("guild_id").setDescription("guild id").setRequired(true))
      )
      .addSubcommand((s) => s.setName("list").setDescription("list trusted guilds"))
    )

    .addSubcommand((s) => s.setName("logs").setDescription("recent detections")
      .addIntegerOption((o) => o.setName("limit").setDescription("how many (default 10)").setRequired(false).setMinValue(1).setMaxValue(50))
    )
    .addSubcommand((s) => s.setName("baseline").setDescription("show live activity and learned baseline for every action"))
    .addSubcommand((s) => s
      .setName("test")
      .setDescription("dry-run a simulated trigger to preview alerts")
      .addStringOption((o) => o.setName("action").setDescription("which action to simulate (default channelDelete)").setRequired(false).setAutocomplete(true))
    ),

  /* ═══════════════════════════════════════════════════════════════
     AUTOCOMPLETE
     ═══════════════════════════════════════════════════════════════ */
  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    if (focused.name === "action") {
      const q = (focused.value || "").toLowerCase();
      const filtered = ACTION_KEYS.filter((k) => k.toLowerCase().includes(q)).slice(0, 25)
        .map((k) => ({ name: k, value: k }));
      return interaction.respond(filtered).catch(() => {});
    }
    return interaction.respond([]).catch(() => {});
  },

  /* ═══════════════════════════════════════════════════════════════
     EXECUTE
     ═══════════════════════════════════════════════════════════════ */
  async execute(interaction) {
    const p = interaction.client.pool;
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand(true);
    const group = interaction.options.getSubcommandGroup(false);

    if (!interaction.deferred) await interaction.deferReply().catch(() => {});
    if (!gateOwner(interaction)) return;

    const cfg = await store.ensureSettingsRow(p, guild.id);

    /* ═══ ENABLE ═══ */
    if (sub === "enable" && !group) {
      if (cfg.enabled) {
        return reply(interaction, aEmbed(`${E.warning} already on`, "antinuke is already enabled. tune it with `/antinuke status`.", COLORS.warn));
      }
      const settings = cfg.settings;
      const safeOn = interaction.options.getBoolean("safe_mode") === true;
      const minutes = interaction.options.getInteger("safe_mode_minutes") || 60;
      if (safeOn) {
        settings.safeMode = { ...settings.safeMode, enabled: true, until: Date.now() + minutes * 60 * 1000 };
      } else {
        settings.safeMode = { ...settings.safeMode, enabled: false, until: 0 };
      }
      await store.saveSettings(p, guild.id, { enabled: true, settings });
      tracker.resetGuild(guild.id);
      await store.baselineSeed(p, guild.id, ACTION_KEYS).catch(() => {});
      return reply(interaction, aEmbed(
        `${E.success} antinuke enabled`,
        `protection is **live now** — detections and punishments start right away.\n\n` +
        `**mode:** \`${cfg.mode}\`\n` +
        `**default punishment:** \`${cfg.punishment}\`\n` +
        `**safe mode:** ${safeOn ? `on until <t:${Math.floor(settings.safeMode.until / 1000)}:R>` : "off"}\n` +
        `**watched actions:** ${ACTION_KEYS.length}\n\n` +
        `-# tune it with \`/antinuke threshold\`, \`/antinuke action-punishment\` and \`/antinuke quarantine-role\`. run \`/antinuke test\` to preview an alert.`,
        COLORS.success,
      ));
    }

    /* ═══ DISABLE ═══ */
    if (sub === "disable" && !group) {
      await store.saveSettings(p, guild.id, { enabled: false });
      return reply(interaction, aEmbed(`${E.trash} disabled`, "antinuke is off.", COLORS.muted));
    }

    /* ═══ STATUS ═══ */
    if (sub === "status" && !group) {
      const s = cfg.settings;
      const logs = await store.listLogs(p, guild.id, 5);
      const wl = await store.whitelistList(p, guild.id);
      const lockdown = await store.lockdownGet(p, guild.id);
      let baselineCount = 0;
      try { baselineCount = (await store.baselineAll(p, guild.id)).length; } catch {}
      const safeOn = s.safeMode?.enabled && s.safeMode.until > Date.now();

      const fields = [
        { name: "state", value: cfg.enabled ? `${E.success} enabled` : `${E.trash} disabled`, inline: true },
        { name: "mode", value: `\`${cfg.mode}\``, inline: true },
        { name: "default punishment", value: `\`${cfg.punishment}\``, inline: true },
        { name: "safe mode", value: safeOn ? `until <t:${Math.floor(s.safeMode.until / 1000)}:R>` : "off", inline: true },
        { name: "escalation", value: s.escalation?.enabled ? `on · ${formatDuration(s.escalation.windowMs)}` : "off", inline: true },
        { name: "rate spike", value: s.rateSpike?.enabled ? `on · ${s.rateSpike.count}/${formatDuration(s.rateSpike.windowMs)}` : "off", inline: true },
        { name: "long window", value: s.longWindow?.enabled ? `on · ×${s.longWindow.multiplier}/${formatDuration(s.longWindow.windowMs)}` : "off", inline: true },
        { name: "raid mode", value: s.raid?.enabled ? `on · ${s.raid.joinsPerMinute}/min` : "off", inline: true },
        { name: "quarantine role", value: s.quarantineRole ? `<@&${s.quarantineRole}>` : "not set", inline: true },
        { name: "auto-panic", value: s.panicOnTrigger ? "on" : "off", inline: true },
        { name: "auto-restore", value: s.autoRestore ? "on" : "off", inline: true },
        { name: "log channel", value: s.notify?.logChannel ? `<#${s.notify.logChannel}>` : "not set", inline: true },
        { name: "whitelist", value: `${wl.length} entr${wl.length === 1 ? "y" : "ies"}`, inline: true },
        { name: "lockdown", value: lockdown?.active ? `${E.lock} ACTIVE until <t:${Math.floor(new Date(lockdown.expires_at).getTime() / 1000)}:R>` : "not active", inline: true },
        { name: "ignored", value: `${(s.ignoreActions || []).length} actions · ${(s.ignoreChannels || []).length} channels`, inline: true },
        { name: "baseline", value: `${baselineCount} actions tracked`, inline: true },
      ];

      const overrides = Object.entries(s.actionPunishments || {});
      if (overrides.length) {
        fields.push({
          name: "per-action punishments",
          value: overrides.map(([action, mode]) => `**${action}** → \`${mode}\``).join(" · ").slice(0, 1024),
          inline: false,
        });
      }

      const embed = new EmbedBuilder()
        .setColor(COLORS.antinuke)
        .setTitle(`${E.shield} antinuke status`)
        .addFields(fields)
        .setFooter({ text: "chromed · antinuke · tune anything with /antinuke" });

      if (logs.length) {
        const recent = logs.slice(0, 3).map((l) => {
          const unix = Math.floor(new Date(l.created_at).getTime() / 1000);
          return `<t:${unix}:R> · <@${l.executor_id}> **${l.action}** ×${l.count} → \`${l.punishment}\``;
        }).join("\n");
        embed.addFields({ name: "recent detections", value: recent, inline: false });
      } else {
        embed.addFields({ name: "recent detections", value: "none yet — stay quiet, or run `/antinuke test` to preview an alert.", inline: false });
      }
      return interaction.editReply({ embeds: [embed] }).catch(() => {});
    }

    /* ═══ SAFE MODE ═══ */
    if (sub === "safe-mode" && group === "settings") {
      const on = interaction.options.getBoolean("enabled") === true;
      const minutes = interaction.options.getInteger("duration_minutes") || 60;
      const s = cfg.settings;
      if (on) {
        s.safeMode = { ...s.safeMode, enabled: true, until: Date.now() + minutes * 60 * 1000 };
      } else {
        s.safeMode = { ...s.safeMode, enabled: false, until: 0 };
      }
      await store.saveSettings(p, guild.id, { settings: s });
      return reply(interaction, aEmbed(
        `${E.success} safe mode ${on ? "on" : "off"}`,
        on
          ? `safe mode is on for **${minutes} min**. detections are only counted during this time; nobody is punished.`
          : "safe mode is off. antinuke enforces normally again.",
        COLORS.success,
      ));
    }

    /* ═══ PUNISHMENT ═══ */
    if (sub === "punishment" && !group) {
      const mode = interaction.options.getString("mode");
      if (!PUNISHMENTS[mode]) return reply(interaction, aEmbed(`${E.error} bad mode`, "unknown punishment.", COLORS.error));
      await store.saveSettings(p, guild.id, { punishment: mode });
      return reply(interaction, aEmbed(`${E.success} punishment set`, `now: **${PUNISHMENTS[mode].label}**`, COLORS.success));
    }

    /* ═══ ACTION PUNISHMENT ═══ */
    if (sub === "action-punishment" && group === "settings") {
      const action = interaction.options.getString("action");
      const mode = interaction.options.getString("mode");
      if (!DEFAULT_THRESHOLDS[action]) {
        return reply(interaction, aEmbed(`${E.error} unknown action`, `\`${action}\` is not a valid action. pick one from autocomplete.`, COLORS.error));
      }
      const s = cfg.settings;
      if (!s.actionPunishments || typeof s.actionPunishments !== "object") s.actionPunishments = {};
      if (mode === "default") {
        delete s.actionPunishments[action];
        await store.saveSettings(p, guild.id, { settings: s });
        return reply(interaction, aEmbed(
          `${E.success} override cleared`,
          `**${action}** uses the default punishment again: \`${cfg.punishment}\`.`,
          COLORS.success,
        ));
      }
      if (!PUNISHMENTS[mode]) return reply(interaction, aEmbed(`${E.error} bad mode`, "unknown punishment.", COLORS.error));
      s.actionPunishments[action] = mode;
      await store.saveSettings(p, guild.id, { settings: s });
      return reply(interaction, aEmbed(
        `${E.success} action punishment set`,
        `**${action}** now triggers **${PUNISHMENTS[mode].label}** instead of the default.`,
        COLORS.success,
      ));
    }

    /* ═══ QUARANTINE ROLE ═══ */
    if (sub === "quarantine-role" && group === "settings") {
      const role = interaction.options.getRole("role");
      const s = cfg.settings;
      s.quarantineRole = role?.id || null;
      await store.saveSettings(p, guild.id, { settings: s });
      return reply(interaction, aEmbed(
        `${E.success} quarantine role`,
        role
          ? `quarantine now strips every role and gives only ${role}.\n-# pick the quarantine punishment with \`/antinuke punishment\` or \`/antinuke action-punishment\`.`
          : "quarantine role cleared. quarantine punishment falls back to strip + 28d timeout.",
        COLORS.success,
      ));
    }

    /* ═══ MODE ═══ */
    if (sub === "mode" && !group) {
      const mode = interaction.options.getString("mode");
      await store.saveSettings(p, guild.id, { mode });
      return reply(interaction, aEmbed(
        `${E.success} mode set`,
        mode === "dry-run"
          ? "dry-run: antinuke will **detect and log** but won't punish."
          : "normal: antinuke will **punish** on trigger.",
        COLORS.success,
      ));
    }

    /* ═══ LOG CHANNEL ═══ */
    if (sub === "log-channel" && !group) {
      const ch = interaction.options.getChannel("channel");
      cfg.settings.notify.logChannel = ch?.id || null;
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(
        `${E.success} log channel`,
        ch ? `alerts go to ${ch}` : "cleared.",
        COLORS.success,
      ));
    }

    /* ═══ NOTIFY ═══ */
    if (sub === "notify" && !group) {
      const who = interaction.options.getString("who");
      const on = interaction.options.getBoolean("enabled");
      if (who === "owner") cfg.settings.notify.dmOwner = on;
      else cfg.settings.notify.dmExecutor = on;
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(`${E.success} notify updated`, `${who} DMs: **${on ? "on" : "off"}**`, COLORS.success));
    }

    /* ═══ AUTO-PANIC ═══ */
    if (sub === "auto-panic" && !group) {
      const on = interaction.options.getBoolean("enabled");
      cfg.settings.panicOnTrigger = on;
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(`${E.success} auto-panic`, `**${on ? "on" : "off"}**`, COLORS.success));
    }

    /* ═══ AUTO-RESTORE ═══ */
    if (sub === "auto-restore" && !group) {
      const on = interaction.options.getBoolean("enabled");
      if (on) {
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId("ar-yes").setLabel("yes, enable").setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId("ar-no").setLabel("cancel").setStyle(ButtonStyle.Secondary),
        );
        await interaction.editReply({
          embeds: [aEmbed(`${E.warning} enable auto-restore?`,
            "auto-restore will **wipe and rebuild your server** after every antinuke trigger using the panic snapshot.\n\n" +
            "if the trigger was a **false positive**, this makes things worse. strongly recommended to keep OFF and use `/backup undo` manually.\n\n" +
            "confirm in 30s.", COLORS.warn)],
          components: [row],
        });
        try {
          const btn = await interaction.channel.awaitMessageComponent({
            componentType: ComponentType.Button,
            time: 30_000,
            filter: (i) => i.user.id === interaction.user.id && ["ar-yes", "ar-no"].includes(i.customId),
          });
          if (btn.customId === "ar-no") {
            return btn.update({ embeds: [aEmbed(`${E.trash} cancelled`, "nothing changed.", COLORS.muted)], components: [] });
          }
          cfg.settings.autoRestore = true;
          await store.saveSettings(p, guild.id, { settings: cfg.settings });
          return btn.update({ embeds: [aEmbed(`${E.success} auto-restore ON`, "good luck.", COLORS.warn)], components: [] });
        } catch {
          return interaction.editReply({ embeds: [aEmbed("timed out", "nothing changed.", COLORS.muted)], components: [] }).catch(() => {});
        }
      } else {
        cfg.settings.autoRestore = false;
        await store.saveSettings(p, guild.id, { settings: cfg.settings });
        return reply(interaction, aEmbed(`${E.success} auto-restore`, "**off**", COLORS.success));
      }
    }

    /* ═══ THRESHOLD ═══ */
    if (sub === "threshold" && !group) {
      const action = interaction.options.getString("action");
      const count = interaction.options.getInteger("count");
      const windowSec = interaction.options.getInteger("window_seconds");
      if (!DEFAULT_THRESHOLDS[action]) return reply(interaction, aEmbed(`${E.error} unknown action`, `\`${action}\` isn't a valid action key.`, COLORS.error));

      cfg.settings.thresholds[action] = count;
      if (windowSec) cfg.settings.windows[action] = windowSec * 1000;
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(
        `${E.success} threshold updated`,
        `**${action}** triggers at **${count}** in **${windowSec || cfg.settings.windows[action] / 1000}s**.`,
        COLORS.success,
      ));
    }

    /* ═══ RESET THRESHOLDS ═══ */
    if (sub === "reset-thresholds" && !group) {
      const s = defaultSettings();
      cfg.settings.thresholds = s.thresholds;
      cfg.settings.windows = s.windows;
      cfg.settings.longWindow = s.longWindow;
      cfg.settings.rateSpike = s.rateSpike;
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(`${E.success} reset`, "thresholds restored to defaults.", COLORS.success));
    }

    /* ═══ ESCALATION ═══ */
    if (sub === "escalation" && group === "settings") {
      const on = interaction.options.getBoolean("enabled");
      const hours = interaction.options.getInteger("window_hours");
      cfg.settings.escalation = {
        ...cfg.settings.escalation,
        enabled: on,
        ...(hours ? { windowMs: hours * 60 * 60 * 1000 } : {}),
      };
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(
        `${E.success} escalation ${on ? "on" : "off"}`,
        on
          ? `repeat offenses within **${formatDuration(cfg.settings.escalation.windowMs)}** upgrade the punishment one step.`
          : "repeat offenses use the same punishment each time.",
        COLORS.success,
      ));
    }

    /* ═══ RATE SPIKE ═══ */
    if (sub === "rate-spike" && group === "settings") {
      const on = interaction.options.getBoolean("enabled");
      const count = interaction.options.getInteger("count");
      const sec = interaction.options.getInteger("window_seconds");
      cfg.settings.rateSpike = {
        ...cfg.settings.rateSpike,
        enabled: on,
        ...(count ? { count } : {}),
        ...(sec ? { windowMs: sec * 1000 } : {}),
      };
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(
        `${E.success} rate spike ${on ? "on" : "off"}`,
        on
          ? `server-wide bursts trigger at **${cfg.settings.rateSpike.count}** actions in **${formatDuration(cfg.settings.rateSpike.windowMs)}**.`
          : "burst detection is off.",
        COLORS.success,
      ));
    }

    /* ═══ LONG WINDOW ═══ */
    if (sub === "long-window" && group === "settings") {
      const on = interaction.options.getBoolean("enabled");
      const multiplier = interaction.options.getInteger("multiplier");
      const sec = interaction.options.getInteger("window_seconds");
      cfg.settings.longWindow = {
        ...cfg.settings.longWindow,
        enabled: on,
        ...(multiplier ? { multiplier } : {}),
        ...(sec ? { windowMs: sec * 1000 } : {}),
      };
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(
        `${E.success} long window ${on ? "on" : "off"}`,
        on
          ? `slow nukes trigger at **threshold ×${cfg.settings.longWindow.multiplier}** inside **${formatDuration(cfg.settings.longWindow.windowMs)}**.`
          : "long window detection is off.",
        COLORS.success,
      ));
    }

    /* ═══ IGNORE CHANNEL ═══ */
    if (sub === "ignore-channel" && !group) {
      const ch = interaction.options.getChannel("channel");
      const remove = interaction.options.getBoolean("remove") || false;
      const list = new Set(cfg.settings.ignoreChannels || []);
      if (remove) list.delete(ch.id);
      else list.add(ch.id);
      cfg.settings.ignoreChannels = [...list];
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(
        `${E.success} ignore list updated`,
        remove ? `${ch} is now monitored.` : `${ch} is now ignored.`,
        COLORS.success,
      ));
    }

    /* ═══ IGNORE ACTION ═══ */
    if (sub === "ignore-action" && group === "settings") {
      const action = interaction.options.getString("action");
      const remove = interaction.options.getBoolean("remove") || false;
      if (!DEFAULT_THRESHOLDS[action]) {
        return reply(interaction, aEmbed(`${E.error} unknown action`, `\`${action}\` is not a valid action. pick one from autocomplete.`, COLORS.error));
      }
      const list = new Set(cfg.settings.ignoreActions || []);
      if (remove) list.delete(action);
      else list.add(action);
      cfg.settings.ignoreActions = [...list];
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(
        `${E.success} ignore list updated`,
        remove ? `**${action}** is now watched again.` : `**${action}** is now ignored completely.`,
        COLORS.success,
      ));
    }

    /* ═══ RAID MODE ═══ */
    if (sub === "raid-mode" && !group) {
      const on = interaction.options.getBoolean("enabled");
      cfg.settings.raid.enabled = on;
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(`${E.success} raid mode`, `**${on ? "on" : "off"}**`, COLORS.success));
    }

    /* ═══ RAID THRESHOLD ═══ */
    if (sub === "raid-threshold" && !group) {
      const count = interaction.options.getInteger("count");
      cfg.settings.raid.joinsPerMinute = count;
      await store.saveSettings(p, guild.id, { settings: cfg.settings });
      return reply(interaction, aEmbed(`${E.success} raid threshold`, `trigger at **${count} joins/min**.`, COLORS.success));
    }

    /* ═══ MANUAL LOCKDOWN ═══ */
    if (sub === "lockdown" && !group) {
      const reason = interaction.options.getString("reason") || "manual lockdown";
      await reply(interaction, aEmbed(`${E.loading} locking down…`, "locking every channel, hold on."));
      const res = await raidmode.lockdown(interaction.client, guild, reason, interaction.user.id);
      return reply(interaction, aEmbed(
        `${E.lock} lockdown active`,
        `**channels locked:** ${res.done}\n**expires:** <t:${Math.floor(res.expiresAt / 1000)}:R>`,
        COLORS.warn,
      ));
    }

    /* ═══ UNLOCK ═══ */
    if (sub === "unlock" && !group) {
      const res = await raidmode.liftLockdown(interaction.client, guild, `manual by ${interaction.user.id}`);
      if (!res.ok) return reply(interaction, aEmbed(`${E.warning} not locked`, "no active lockdown.", COLORS.warn));
      return reply(interaction, aEmbed(`${E.unlock} unlocked`, `**channels restored:** ${res.done}`, COLORS.success));
    }

    /* ═══ WHITELIST GROUP ═══ */
    if (group === "whitelist") {
      if (sub === "add") {
        const target = interaction.options.getMentionable("target");
        let type = "user";
        if (target?.members) type = "role";
        else if (target?.user?.bot) type = "bot";
        else if (target?.bot) type = "bot";
        const targetId = target.id;
        await store.whitelistAdd(p, guild.id, targetId, type, interaction.user.id);
        try { tracker.markWhitelistGrace(targetId); } catch {}
        return reply(interaction, aEmbed(`${E.success} whitelisted`, `<@${targetId}> added as **${type}**.`, COLORS.success));
      }

      if (sub === "remove") {
        const target = interaction.options.getMentionable("target");
        let type = "user";
        if (target?.members) type = "role";
        else if (target?.user?.bot || target?.bot) type = "bot";
        const ok = await store.whitelistRemove(p, guild.id, target.id, type);
        if (!ok) return reply(interaction, aEmbed(`${E.warning} not on list`, "that target isn't whitelisted.", COLORS.warn));
        return reply(interaction, aEmbed(`${E.success} removed`, `<@${target.id}> no longer bypasses antinuke.`, COLORS.success));
      }

      if (sub === "list") {
        const rows = await store.whitelistList(p, guild.id);
        if (!rows.length) return reply(interaction, aEmbed(`${E.list} empty whitelist`, "only the server owner and chromed bypass antinuke."));
        const grouped = { user: [], role: [], bot: [] };
        for (const r of rows) grouped[r.target_type]?.push(r.target_id);
        const lines = [];
        if (grouped.user.length) lines.push(`**users**\n${grouped.user.map((id) => `<@${id}>`).join(", ")}`);
        if (grouped.role.length) lines.push(`**roles**\n${grouped.role.map((id) => `<@&${id}>`).join(", ")}`);
        if (grouped.bot.length) lines.push(`**bots**\n${grouped.bot.map((id) => `<@${id}>`).join(", ")}`);
        return reply(interaction, aEmbed(`${E.list} whitelist (${rows.length})`, lines.join("\n\n")));
      }

      if (sub === "clear") {
        const n = await store.whitelistClear(p, guild.id);
        return reply(interaction, aEmbed(`${E.trash} cleared`, `removed **${n}** entries.`, COLORS.muted));
      }
    }

    /* ═══ TRUST GROUP ═══ */
    if (group === "trust") {
      if (sub === "add") {
        const targetGuild = interaction.options.getString("guild_id").trim();
        const share = interaction.options.getBoolean("share_bans") ?? false;
        const accept = interaction.options.getBoolean("accept_bans") ?? false;
        if (!/^\d{15,25}$/.test(targetGuild)) return reply(interaction, aEmbed(`${E.error} bad id`, "that doesn't look like a guild id.", COLORS.error));
        if (targetGuild === guild.id) return reply(interaction, aEmbed(`${E.error} that's you`, "can't trust yourself.", COLORS.error));
        await store.trustAdd(p, guild.id, targetGuild, share, accept, interaction.user.id);
        return reply(interaction, aEmbed(
          `${E.success} trust added`,
          `**guild:** \`${targetGuild}\`\n**share our bans:** ${share}\n**accept their bans:** ${accept}`,
          COLORS.success,
        ));
      }
      if (sub === "remove") {
        const targetGuild = interaction.options.getString("guild_id").trim();
        const ok = await store.trustRemove(p, guild.id, targetGuild);
        if (!ok) return reply(interaction, aEmbed(`${E.warning} not trusted`, "that guild isn't on your trust list.", COLORS.warn));
        return reply(interaction, aEmbed(`${E.success} removed`, `\`${targetGuild}\` is no longer trusted.`, COLORS.success));
      }
      if (sub === "list") {
        const rows = await store.trustList(p, guild.id);
        if (!rows.length) return reply(interaction, aEmbed(`${E.list} no trusted guilds`, "add one with `/antinuke trust add`."));
        const lines = rows.map((r) => {
          const tags = [];
          if (r.share_bans) tags.push("share→");
          if (r.accept_bans) tags.push("←accept");
          return `\`${r.trusted_guild}\` ${tags.join(" ")}`;
        });
        return reply(interaction, aEmbed(`${E.list} trusted guilds (${rows.length})`, lines.join("\n")));
      }
    }

    /* ═══ LOGS ═══ */
    if (sub === "logs" && !group) {
      const limit = interaction.options.getInteger("limit") || 10;
      const rows = await store.listLogs(p, guild.id, limit);
      if (!rows.length) return reply(interaction, aEmbed(`${E.list} no detections`, "nothing has triggered antinuke."));
      const lines = rows.map((r) => {
        const unix = Math.floor(new Date(r.created_at).getTime() / 1000);
        const esc = r.escalated ? " (escalated)" : "";
        return `<t:${unix}:R> · <@${r.executor_id}> **${r.action}** ×${r.count}${esc} → \`${r.punishment}\``;
      });
      return reply(interaction, aEmbed(`${E.list} recent detections (${rows.length})`, lines.join("\n")));
    }

    /* ═══ BASELINE ═══ */
    if (sub === "baseline" && !group) {
      await store.baselineSeed(p, guild.id, ACTION_KEYS).catch(() => {});
      let rows = [];
      try { rows = await store.baselineAll(p, guild.id); } catch {}
      const byAction = new Map(rows.map((r) => [r.action, r]));
      const lines = ACTION_KEYS.map((action) => {
        const row = byAction.get(action) || { sample_count: 0, avg_per_min: 0 };
        const live = tracker.guildActivity(guild.id, action, 60_000);
        const avg = Number(row.avg_per_min || 0).toFixed(2);
        const threshold = cfg.settings.thresholds[action] ?? DEFAULT_THRESHOLDS[action];
        const windowSec = Math.round((cfg.settings.windows[action] ?? DEFAULT_WINDOWS[action]) / 1000);
        return `**${action}** — live **${live}**/min · avg **${avg}**/min · ${row.sample_count || 0} samples · triggers at ${threshold}/${windowSec}s`;
      });
      const embed = new EmbedBuilder()
        .setColor(COLORS.antinuke)
        .setTitle(`${E.list} baseline activity`)
        .setDescription(lines.join("\n").slice(0, 4096))
        .setFooter({ text: "chromed · antinuke · live = last 60s · ready from the first minute" });
      return interaction.editReply({ embeds: [embed] }).catch(() => {});
    }

    /* ═══ TEST ═══ */
    if (sub === "test" && !group) {
      const action = interaction.options.getString("action") || "channelDelete";
      if (!DEFAULT_THRESHOLDS[action]) {
        return reply(interaction, aEmbed(`${E.error} unknown action`, `\`${action}\` is not a valid action.`, COLORS.error));
      }
      const threshold = cfg.settings.thresholds[action] ?? DEFAULT_THRESHOLDS[action];
      const windowMs = cfg.settings.windows[action] ?? DEFAULT_WINDOWS[action];
      const simPunishment = engine.resolvePunishment(cfg, action);
      const fake = {
        executorId: interaction.user.id,
        action,
        count: threshold,
        threshold,
        windowMs,
        punishment: simPunishment + " (SIMULATION)",
        escalated: false,
        punishResult: { actions: ["simulation only — no action taken"] },
        snapshotId: null,
      };
      await engine.notifyGuild(interaction.client, guild, cfg, fake);
      return reply(interaction, aEmbed(
        `${E.success} test fired`,
        `simulated **${action}** alert. check your log channel (and owner DM if enabled). nothing was punished.`,
        COLORS.success,
      ));
    }
  },
};
