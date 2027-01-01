const {
  SlashCommandBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SectionBuilder,
  ThumbnailBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require("discord.js");
const { MODULES, getModuleIdForCommand } = require("../utils/modules");
const { getGuildToggles } = require("../utils/toggles");

const E = {
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  link: "<:Link:1525603398341103806>",
  announce: "<:Discord_Announcements:1526028541270167593>",
};

const V2 = MessageFlags.IsComponentsV2;
const ACCENT = 0x7c7ce0;
const INVITE_URL = "https://discord.com/oauth2/authorize?client_id=1458944258454065377";
const SUPPORT_URL = "https://discord.gg/chrxmaticc";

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

function splitLines(text, limit = 3500) {
  const lines = String(text || "").split("\n");
  const out = [];
  let cur = "";
  for (const line of lines) {
    if (!cur) { cur = line; continue; }
    if (cur.length + 1 + line.length <= limit) cur += `\n${line}`;
    else { out.push(cur); cur = line; }
  }
  if (cur) out.push(cur);
  return out.length ? out : ["no commands in this plugin."];
}

function modulePayload(mod) {
  const container = new ContainerBuilder().setAccentColor(mod.color || ACCENT);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${mod.emoji} ${mod.label}`));
  const text = mod.commands.map((c) => `> \`/${c.name}\` — ${c.description}`).join("\n");
  for (const chunk of splitLines(text)) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(chunk));
  }
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# ${mod.commands.length} commands · /help`)
  );
  return { components: [container], flags: V2 };
}

function helpPayload(resolvedClient, modules, total, serverCount, disabled = false) {
  const container = new ContainerBuilder().setAccentColor(ACCENT);
  const header =
    `## ${E.ai} Chrxmaticc AI · 炫克人工智能\n` +
    `pick a plugin from the dropdown to see its commands.\n` +
    `-# commands disabled with \`/toggle\` are hidden here.`;
  const avatar = resolvedClient?.user?.displayAvatarURL?.() || null;
  let addedHeader = false;
  if (avatar) {
    try {
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(header))
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar))
      );
      addedHeader = true;
    } catch { addedHeader = false; }
  }
  if (!addedHeader) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(header));

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `**__options__**\n` +
        `> \`<option>\` is required. \`[option]\` is optional.\n` +
        `**__commands__**\n` +
        `> **${total}** commands in **${modules.length}** plugins.\n` +
        `**__prefix__**\n` +
        `> every command also works with the server prefix, like \`!help\` or \`,help\`.\n` +
        `**__quick links__**\n` +
        `> ${E.announce} **[support server](${SUPPORT_URL})** — get help and report bugs.\n` +
        `> ${E.link} **[invite me twin](${INVITE_URL})** — add chromed to your server.`
    )
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# Chrxmaticc AI · 炫克人工智能 · ${serverCount} servers`)
  );

  if (modules.length) {
    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId("help_module")
      .setPlaceholder(disabled ? "menu closed" : "select a plugin")
      .setDisabled(disabled)
      .addOptions(modules.slice(0, 25).map((mod) => ({
        label: mod.label.slice(0, 100),
        value: mod.id,
        emoji: mod.emoji,
        description: `${mod.commands.length} commands`,
      })));
    container.addActionRowComponents(new ActionRowBuilder().addComponents(selectMenu));
  }

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel("support server")
        .setStyle(ButtonStyle.Link)
        .setURL(SUPPORT_URL)
        .setEmoji(E.announce),
      new ButtonBuilder()
        .setLabel("invite chromed")
        .setStyle(ButtonStyle.Link)
        .setURL(INVITE_URL)
        .setEmoji(E.link)
    )
  );

  return { components: [container], flags: V2 };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("help")
    .setDescription("show every command and plugin with a sleek menu"),

  async execute(interaction, client) {
    const resolvedClient = client || interaction.client;
    let toggles = { disabledCommands: new Set(), disabledPlugins: new Set() };
    try {
      toggles = await getGuildToggles(resolvedClient?.pool, interaction.guildId);
    } catch {}
    const modules = buildModules(resolvedClient, toggles);
    const total = modules.reduce((sum, mod) => sum + mod.commands.length, 0);
    const serverCount = resolvedClient?.guilds?.cache?.size || 0;

    await interaction.reply(helpPayload(resolvedClient, modules, total, serverCount));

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
        return menu.reply({ content: "this is not your help menu.", flags: MessageFlags.Ephemeral }).catch(() => {});
      }
      const mod = modules.find((m) => m.id === menu.values?.[0]);
      if (!mod) {
        return menu.reply({ content: "that plugin is not available.", flags: MessageFlags.Ephemeral }).catch(() => {});
      }
      return menu.reply({ ...modulePayload(mod), flags: V2 | MessageFlags.Ephemeral }).catch(() => {});
    });

    collector.on("end", () => {
      interaction.editReply(helpPayload(resolvedClient, modules, total, serverCount, true)).catch(() => {});
    });
  },
};
