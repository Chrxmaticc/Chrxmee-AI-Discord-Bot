const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, MessageFlags } = require("discord.js");
const { MODULES, getModule, isValidPlugin, listPluginIds } = require("../utils/modules");
const { setGuildToggle, listGuildToggles, clearGuildToggles } = require("../utils/toggles");
const { parseAliasTarget } = require("../utils/aliases");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  settings: "<:Settings:1525601248278216725>",
  lock: "<:lock:1530377198324945056>",
  unlock: "<:unlock:1530377714995826831>",
};

function canManage(interaction) {
  try {
    if (interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild)) return true;
  } catch {}
  try {
    if (interaction.member?.permissions?.has?.(PermissionFlagsBits.ManageGuild)) return true;
  } catch {}
  return false;
}

function normalizeName(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^[!/]+/, "")
    .replace(/\s+/g, " ");
}

function getCommands(client, interaction) {
  return client?.commands || interaction.client?.commands || new Map();
}

function subcommandList(commands) {
  const out = [];
  for (const [name, command] of commands) {
    if (name === "toggle") continue;
    let meta;
    try { meta = command.data.toJSON(); } catch { continue; }
    for (const opt of meta.options || []) {
      if (opt.type === 1) out.push(`${name} ${opt.name}`);
      else if (opt.type === 2) {
        for (const sub of opt.options || []) {
          if (sub.type === 1) out.push(`${name} ${opt.name} ${sub.name}`);
        }
      }
    }
  }
  return out;
}

// Accepts a top-level command (`snipe`) or a subcommand path (`snipe clear`,
// `ai user show`). Subcommands are stored with their full path.
function resolveToggleTarget(rawName, commands) {
  const name = normalizeName(rawName);
  if (!name) return { error: "give a command or subcommand name." };
  if (name === "toggle" || name.startsWith("toggle ")) {
    return { error: "`/toggle` cannot be turned off." };
  }
  if (commands.has(name)) return { kind: "command", name };
  const lookup = (n) => commands.get(n) || commands.get(String(n || "").toLowerCase()) || null;
  const parsed = parseAliasTarget(name, lookup);
  if (parsed && parsed.chain && parsed.chain !== parsed.commandName && parsed.commandName !== "toggle") {
    return { kind: "subcommand", name: parsed.chain, commandName: parsed.commandName };
  }
  return { error: `\`${rawName}\` is not a command or subcommand.` };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("toggle")
    .setDescription("turn commands, subcommands or whole plugins on or off in this server")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub.setName("command").setDescription("turn one command or subcommand on or off in this server")
        .addStringOption((opt) =>
          opt.setName("name").setDescription("command or subcommand, like snipe or snipe clear").setRequired(true).setAutocomplete(true)
        )
        .addBooleanOption((opt) =>
          opt.setName("enabled").setDescription("true = on, false = off").setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub.setName("plugin").setDescription("turn a whole plugin (command group) on or off")
        .addStringOption((opt) =>
          opt.setName("name").setDescription("plugin name").setRequired(true).setAutocomplete(true)
        )
        .addBooleanOption((opt) =>
          opt.setName("enabled").setDescription("true = on, false = off").setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub.setName("list").setDescription("show which commands, subcommands and plugins are turned off")
    )
    .addSubcommand((sub) =>
      sub.setName("reset").setDescription("turn every command, subcommand and plugin back on")
    ),

  async autocomplete(interaction, client) {
    try {
      const focused = interaction.options.getFocused(true);
      if (focused.name !== "name") return interaction.respond([]).catch(() => {});
      const sub = interaction.options.getSubcommand(false);
      const query = String(focused.value || "").toLowerCase().trim();
      let values = [];
      if (sub === "plugin") {
        values = listPluginIds().map((id) => ({
          name: `${id} — ${MODULES[id].label}`,
          value: id,
        }));
      } else {
        const commands = getCommands(client, interaction);
        const names = commands ? [...commands.keys()] : [];
        const commandChoices = names
          .filter((name) => name !== "toggle")
          .map((name) => ({ name, value: name }));
        const subChoices = subcommandList(commands).map((value) => ({ name: value, value }));
        values = [...commandChoices, ...subChoices];
      }
      const filtered = values.filter((choice) =>
        !query || choice.value.includes(query) || choice.name.toLowerCase().includes(query)
      );
      if (query) {
        filtered.sort((a, b) => {
          const ap = a.value.startsWith(query) ? 0 : 1;
          const bp = b.value.startsWith(query) ? 0 : 1;
          return ap - bp || a.value.localeCompare(b.value);
        });
      }
      return interaction.respond(filtered.slice(0, 25)).catch(() => {});
    } catch {
      return interaction.respond([]).catch(() => {});
    }
  },

  async execute(interaction, client) {
    if (!canManage(interaction)) {
      return interaction.reply({ content: `${E.error} you need **Manage Server** to toggle commands.`, flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    const pool = client?.pool || interaction.client?.pool;
    const guildId = interaction.guildId || interaction.guild?.id;
    const sub = interaction.options.getSubcommand();

    if (!pool || !guildId) {
      return interaction.reply({ content: `${E.error} this command only works in a server.`, flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    if (sub === "command") {
      const rawName = interaction.options.getString("name") || "";
      const enabled = interaction.options.getBoolean("enabled") === true;
      const commands = getCommands(client, interaction);
      const target = resolveToggleTarget(rawName, commands);
      if (target?.error) {
        return interaction.reply({ content: `${E.error} ${target.error}`, flags: MessageFlags.Ephemeral }).catch(() => {});
      }
      await setGuildToggle(pool, guildId, target.kind, target.name, enabled, interaction.user.id);
      const isSub = target.kind === "subcommand";
      const kindLabel = isSub ? "subcommand" : "command";
      const embed = new EmbedBuilder()
        .setColor(enabled ? 0x57f287 : 0x7c7ce0)
        .setTitle(`${enabled ? E.unlock : E.lock} ${kindLabel} ${enabled ? "enabled" : "disabled"}`)
        .setDescription(enabled
          ? `\`/${target.name}\` is now on in this server.`
          : isSub
            ? `\`/${target.name}\` is now off in this server. the rest of \`/${target.commandName}\` still works.`
            : `\`/${target.name}\` is now off in this server. it will not respond to slash or prefix use until an admin turns it back on.`)
        .setFooter({ text: isSub ? "only this subcommand is blocked · /toggle list shows all" : "manage commands and subcommands with /toggle" });
      return interaction.reply({ embeds: [embed] }).catch(() => {});
    }

    if (sub === "plugin") {
      const rawName = interaction.options.getString("name") || "";
      const name = rawName.trim().toLowerCase();
      const enabled = interaction.options.getBoolean("enabled") === true;
      if (!isValidPlugin(name)) {
        return interaction.reply({
          content: `${E.error} \`${rawName}\` is not a plugin. available plugins: ${listPluginIds().join(", ")}`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      const mod = getModule(name);
      await setGuildToggle(pool, guildId, "plugin", name, enabled, interaction.user.id);
      const embed = new EmbedBuilder()
        .setColor(enabled ? 0x57f287 : 0x7c7ce0)
        .setTitle(`${enabled ? E.unlock : E.lock} plugin ${enabled ? "enabled" : "disabled"}`)
        .setDescription(enabled
          ? `the **${mod.label}** plugin is now on in this server.`
          : `the **${mod.label}** plugin is now off in this server. its commands will not respond until an admin turns it back on.`)
        .setFooter({ text: "manage plugins with /toggle" });
      return interaction.reply({ embeds: [embed] }).catch(() => {});
    }

    if (sub === "list") {
      const rows = await listGuildToggles(pool, guildId);
      const disabledCommands = rows.filter((r) => r.kind === "command").map((r) => `\`/${r.name}\``);
      const disabledSubcommands = rows.filter((r) => r.kind === "subcommand").map((r) => `\`/${r.name}\``);
      const disabledPlugins = rows.filter((r) => r.kind === "plugin").map((r) => `\`${r.name}\` (${getModule(r.name)?.label || r.name})`);
      const embed = new EmbedBuilder()
        .setColor(0x7c7ce0)
        .setTitle(`${E.settings} server toggles`)
        .addFields(
          { name: "disabled commands", value: disabledCommands.length ? disabledCommands.join(", ").slice(0, 1024) : "none", inline: false },
          { name: "disabled subcommands", value: disabledSubcommands.length ? disabledSubcommands.join(", ").slice(0, 1024) : "none", inline: false },
          { name: "disabled plugins", value: disabledPlugins.length ? disabledPlugins.join(", ").slice(0, 1024) : "none", inline: false }
        )
        .setFooter({ text: "/toggle command name:<command or subcommand> to change these" });
      return interaction.reply({ embeds: [embed] }).catch(() => {});
    }

    if (sub === "reset") {
      await clearGuildToggles(pool, guildId);
      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${E.unlock} toggles reset`)
        .setDescription("every command, subcommand and plugin is back on in this server.");
      return interaction.reply({ embeds: [embed] }).catch(() => {});
    }
  },
};
