const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require("discord.js");
const { MODULES, getModule, isValidPlugin, listPluginIds } = require("../utils/modules");
const { setGuildToggle, listGuildToggles, clearGuildToggles } = require("../utils/toggles");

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

module.exports = {
  data: new SlashCommandBuilder()
    .setName("toggle")
    .setDescription("turn commands or whole plugins on or off in this server")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(sub =>
      sub.setName("command").setDescription("turn one command on or off in this server")
        .addStringOption(opt =>
          opt.setName("name").setDescription("command name").setRequired(true).setAutocomplete(true)
        )
        .addBooleanOption(opt =>
          opt.setName("enabled").setDescription("true = on, false = off").setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName("plugin").setDescription("turn a whole plugin (command group) on or off")
        .addStringOption(opt =>
          opt.setName("name").setDescription("plugin name").setRequired(true).setAutocomplete(true)
        )
        .addBooleanOption(opt =>
          opt.setName("enabled").setDescription("true = on, false = off").setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName("list").setDescription("show which commands and plugins are turned off")
    )
    .addSubcommand(sub =>
      sub.setName("reset").setDescription("turn every command and plugin back on")
    ),

  async autocomplete(interaction, client) {
    try {
      const focused = interaction.options.getFocused(true);
      if (focused.name !== "name") return interaction.respond([]).catch(() => {});
      const sub = interaction.options.getSubcommand(false);
      const query = String(focused.value || "").toLowerCase();
      let choices = [];
      if (sub === "plugin") {
        choices = listPluginIds().map(id => ({
          name: `${id} — ${MODULES[id].label}`,
          value: id,
        }));
      } else {
        const names = client?.commands ? [...client.commands.keys()] : [];
        choices = names
          .filter(name => name !== "toggle")
          .map(name => ({ name, value: name }));
      }
      const filtered = choices.filter(choice =>
        !query || choice.value.includes(query) || choice.name.toLowerCase().includes(query)
      ).slice(0, 25);
      return interaction.respond(filtered).catch(() => {});
    } catch {
      return interaction.respond([]).catch(() => {});
    }
  },

  async execute(interaction, client) {
    if (!canManage(interaction)) {
      return interaction.reply({ content: `${E.error} you need **Manage Server** to toggle commands.`, flags: 64 }).catch(() => {});
    }

    const pool = client?.pool || interaction.client?.pool;
    const guildId = interaction.guildId || interaction.guild?.id;
    const sub = interaction.options.getSubcommand();

    if (!pool || !guildId) {
      return interaction.reply({ content: `${E.error} this command only works in a server.`, flags: 64 }).catch(() => {});
    }

    if (sub === "command") {
      const rawName = interaction.options.getString("name") || "";
      const name = rawName.trim().toLowerCase().replace(/^\//, "");
      const enabled = interaction.options.getBoolean("enabled") === true;
      if (name === "toggle") {
        return interaction.reply({ content: `${E.error} \`/toggle\` cannot be turned off.`, flags: 64 }).catch(() => {});
      }
      const known = client?.commands?.has?.(name) || Boolean(interaction.client?.commands?.has?.(name));
      if (!known) {
        return interaction.reply({ content: `${E.error} \`${rawName}\` is not a command.`, flags: 64 }).catch(() => {});
      }
      await setGuildToggle(pool, guildId, "command", name, enabled, interaction.user.id);
      const embed = new EmbedBuilder()
        .setColor(enabled ? 0x57f287 : 0x7c7ce0)
        .setTitle(`${enabled ? E.unlock : E.lock} command ${enabled ? "enabled" : "disabled"}`)
        .setDescription(enabled
          ? `\`/${name}\` is now on in this server.`
          : `\`/${name}\` is now off in this server. it will not respond to slash or prefix use until an admin turns it back on.`)
        .setFooter({ text: "manage commands with /toggle" });
      return interaction.reply({ embeds: [embed] });
    }

    if (sub === "plugin") {
      const rawName = interaction.options.getString("name") || "";
      const name = rawName.trim().toLowerCase();
      const enabled = interaction.options.getBoolean("enabled") === true;
      if (!isValidPlugin(name)) {
        return interaction.reply({
          content: `${E.error} \`${rawName}\` is not a plugin. available plugins: ${listPluginIds().join(", ")}`,
          flags: 64,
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
      return interaction.reply({ embeds: [embed] });
    }

    if (sub === "list") {
      const rows = await listGuildToggles(pool, guildId);
      const disabledCommands = rows.filter(r => r.kind === "command").map(r => `\`/${r.name}\``);
      const disabledPlugins = rows.filter(r => r.kind === "plugin").map(r => `\`${r.name}\` (${getModule(r.name)?.label || r.name})`);
      const embed = new EmbedBuilder()
        .setColor(0x7c7ce0)
        .setTitle(`${E.settings} server toggles`)
        .addFields(
          { name: "disabled commands", value: disabledCommands.length ? disabledCommands.join(", ").slice(0, 1024) : "none", inline: false },
          { name: "disabled plugins", value: disabledPlugins.length ? disabledPlugins.join(", ").slice(0, 1024) : "none", inline: false }
        )
        .setFooter({ text: "/toggle command or /toggle plugin to change these" });
      return interaction.reply({ embeds: [embed] });
    }

    if (sub === "reset") {
      await clearGuildToggles(pool, guildId);
      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${E.unlock} toggles reset`)
        .setDescription("every command and plugin is back on in this server.");
      return interaction.reply({ embeds: [embed] });
    }
  },
};
