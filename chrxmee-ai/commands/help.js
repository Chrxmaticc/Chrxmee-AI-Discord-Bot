const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const { MODULES, getModuleIdForCommand } = require("../utils/modules");
const { getGuildToggles } = require("../utils/toggles");

const E = {
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  link: "<:Link:1525603398341103806>",
  announce: "<:Discord_Announcements:1526028541270167593>",
};

function buildModules(client, toggles) {
  const modules = {};
  for (const [id, def] of Object.entries(MODULES)) {
    modules[id] = { id, label: def.label, emoji: def.emoji, color: def.color, commands: [] };
  }
  const list = client?.commands ? [...client.commands.values()] : [];
  for (const command of list) {
    if (!command?.data?.name) continue;
    const id = getModuleIdForCommand(command.data.name);
    const mod = modules[id] || modules.other;
    if (toggles.disabledPlugins.has(id) || toggles.disabledCommands.has(command.data.name)) continue;
    mod.commands.push({
      name: command.data.name,
      description: String(command.data.description || "no description").replace(/\s+/g, " ").slice(0, 95),
    });
  }
  const ordered = [];
  for (const id of Object.keys(MODULES)) {
    const mod = modules[id];
    if (!mod.commands.length) continue;
    mod.commands.sort((a, b) => a.name.localeCompare(b.name));
    ordered.push(mod);
  }
  return ordered;
}

function moduleEmbed(mod) {
  const lines = mod.commands.map(c => `> \`/${c.name}\` — ${c.description}`);
  let description = lines.join("\n");
  if (description.length > 4000) description = `${description.slice(0, 3990)}…`;
  return new EmbedBuilder()
    .setColor(mod.color)
    .setTitle(`${mod.emoji} ${mod.label}`)
    .setDescription(description || "no commands in this plugin.")
    .setFooter({ text: `${mod.commands.length} commands · /help` });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("help")
    .setDescription("show every command and plugin with sections"),

  async execute(interaction, client) {
    const resolvedClient = client || interaction.client;
    let toggles = { disabledCommands: new Set(), disabledPlugins: new Set() };
    try {
      toggles = await getGuildToggles(resolvedClient?.pool, interaction.guildId);
    } catch {}
    const modules = buildModules(resolvedClient, toggles);
    const total = modules.reduce((sum, mod) => sum + mod.commands.length, 0);
    const serverCount = resolvedClient?.guilds?.cache?.size || 0;

    const embed = new EmbedBuilder()
      .setColor(0x7c7ce0)
      .setTitle(`${E.ai} Chrxmaticc AI · 炫克人工智能`)
      .setDescription(
        `pick a plugin from the dropdown to see its commands.\n` +
        `commands disabled with \`/toggle\` are hidden here.`
      )
      .addFields(
        { name: "options", value: "`<option>` is required. `[option]` is optional.", inline: false },
        { name: "commands", value: `**${total}** commands in **${modules.length}** plugins`, inline: true },
        { name: "prefix", value: "every command also works with the server prefix, like `!help` or `,help`.", inline: true },
        {
          name: "quick links",
          value: `> ${E.announce} **[support server](https://discord.gg/chrxmaticc)** — get help and report bugs.\n` +
                 `> ${E.link} **[invite me twin](https://discord.com/oauth2/authorize?client_id=1458944258454065377)** — add chromed to your server.`,
          inline: false,
        }
      )
      .setThumbnail(resolvedClient?.user?.displayAvatarURL?.() || null)
      .setFooter({ text: `Chrxmaticc AI · 炫克人工智能 · ${serverCount} servers` });

    const components = [];
    if (modules.length) {
      const selectMenu = new StringSelectMenuBuilder()
        .setCustomId("help_module")
        .setPlaceholder("select a plugin")
        .addOptions(modules.slice(0, 25).map(mod => ({
          label: mod.label.slice(0, 100),
          value: mod.id,
          emoji: mod.emoji,
          description: `${mod.commands.length} commands`,
        })));
      components.push(new ActionRowBuilder().addComponents(selectMenu));
    }

    const supportButton = new ButtonBuilder()
      .setLabel("support server")
      .setStyle(ButtonStyle.Link)
      .setURL("https://discord.gg/chrxmaticc")
      .setEmoji("<:Discord_Announcements:1526028541270167593>");
    components.push(new ActionRowBuilder().addComponents(supportButton));

    await interaction.reply({ embeds: [embed], components });

    let reply = null;
    try {
      reply = await interaction.fetchReply();
    } catch {
      reply = null;
    }
    if (!reply || typeof reply.createMessageComponentCollector !== "function") return;

    const collector = reply.createMessageComponentCollector({ time: 300000 });

    collector.on("collect", async (menu) => {
      if (menu.customId !== "help_module") return;
      if (menu.user.id !== interaction.user.id) {
        return menu.reply({ content: "this is not your help menu.", flags: 64 }).catch(() => {});
      }
      const mod = modules.find(m => m.id === menu.values?.[0]);
      if (!mod) return menu.reply({ content: "that plugin is not available.", flags: 64 }).catch(() => {});
      return menu.reply({ embeds: [moduleEmbed(mod)], flags: 64 }).catch(() => {});
    });

    collector.on("end", () => {
      interaction.editReply({ components: [] }).catch(() => {});
    });
  },
};
