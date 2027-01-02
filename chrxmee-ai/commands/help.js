const {
  SlashCommandBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SectionBuilder,
  ThumbnailBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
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
  settings: "<:Settings:1525601248278216725>",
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
    let subs = [];
    try {
      const json = command.data.toJSON();
      subs = (json.options || [])
        .filter((opt) => opt.type === 1 || opt.type === 2)
        .filter((opt) => !toggles.disabledSubcommands?.has(`${command.data.name} ${opt.name}`.toLowerCase()))
        .map((opt) => opt.name);
    } catch {}
    mod.commands.push({
      name: command.data.name,
      description: String(command.data.description || "no description").replace(/\s+/g, " ").slice(0, 95),
      subs,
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
  return out.length ? out : ["no commands in this section."];
}

function separator(container) {
  try {
    container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
    );
  } catch {}
}

function sectionLabel(mod) {
  const names = mod.commands.slice(0, 3).map((c) => `/${c.name}`).join(", ");
  const extra = mod.commands.length > 3 ? " and more" : "";
  return `${mod.commands.length} commands · ${names}${extra}`.slice(0, 100);
}

function sectionSelect(modules, disabled = false, placeholder = "pick a section") {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("help_module")
      .setPlaceholder(disabled ? "menu closed" : placeholder)
      .setDisabled(disabled)
      .addOptions(modules.slice(0, 25).map((mod) => ({
        label: mod.label.slice(0, 100),
        value: mod.id,
        emoji: mod.emoji,
        description: sectionLabel(mod),
      })))
  );
}

function linkRow(showHome = false, homeDisabled = false) {
  const buttons = [];
  if (showHome) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId("help_home")
        .setLabel("back to home")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(homeDisabled)
    );
  }
  buttons.push(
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
  );
  return new ActionRowBuilder().addComponents(buttons);
}

function homePayload(resolvedClient, modules, total, serverCount, disabled = false) {
  const container = new ContainerBuilder().setAccentColor(ACCENT);
  const header =
    `## ${E.ai} Chrxmaticc AI · 炫克人工智能\n` +
    `every command chromed has, in one place.\n` +
    `-# pick a section below · commands off with \`/toggle\` stay hidden.`;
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

  separator(container);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `### ${E.settings} quick start\n` +
        `> \`/help\` — open this menu\n` +
        `> \`/preference\` — colors, embed style and calm yes/no\n` +
        `> \`/alias add <target> <name>\` — short commands\n` +
        `> \`/say\` — send a message as chromed\n` +
        `> \`<option>\` is required and \`[option]\` is optional.`
    )
  );

  separator(container);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `**${total}** commands · **${modules.length}** sections · **${serverCount}** servers`
    )
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# Chrxmaticc AI · 炫克人工智能 · every command works with the server prefix too`)
  );

  if (modules.length) container.addActionRowComponents(sectionSelect(modules, disabled, "pick a section"));
  container.addActionRowComponents(linkRow(false));

  return { components: [container], flags: V2 };
}

function modulePayload(mod, modules, index) {
  const container = new ContainerBuilder().setAccentColor(mod.color || ACCENT);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`## ${mod.emoji} ${mod.label}`)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `**${mod.commands.length}** commands in this section · pick another section below.`
    )
  );
  separator(container);

  const lines = mod.commands.map((c) => {
    const subs = c.subs?.length ? `\n> -# ${c.subs.slice(0, 12).join(" · ")}` : "";
    return `> **\`/${c.name}\`** — ${c.description}${subs}`;
  });
  for (const chunk of splitLines(lines.join("\n"))) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(chunk.slice(0, 4000)));
  }

  separator(container);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# /help · section ${index + 1} of ${modules.length}`)
  );

  if (modules.length) container.addActionRowComponents(sectionSelect(modules, false, "choose another section"));
  container.addActionRowComponents(linkRow(true));

  return { components: [container], flags: V2 };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("help")
    .setDescription("show every command and section with an interactive menu"),

  async execute(interaction, client) {
    const resolvedClient = client || interaction.client;
    let toggles = { disabledCommands: new Set(), disabledPlugins: new Set(), disabledSubcommands: new Set() };
    try {
      toggles = await getGuildToggles(resolvedClient?.pool, interaction.guildId);
    } catch {}
    const modules = buildModules(resolvedClient, toggles);
    const total = modules.reduce((sum, mod) => sum + mod.commands.length, 0);
    const serverCount = resolvedClient?.guilds?.cache?.size || 0;

    await interaction.reply(homePayload(resolvedClient, modules, total, serverCount));

    let reply = null;
    try {
      reply = await interaction.fetchReply();
    } catch {
      reply = null;
    }
    if (!reply || typeof reply.createMessageComponentCollector !== "function") return;

    const collector = reply.createMessageComponentCollector({ time: 300000 });

    collector.on("collect", async (menu) => {
      if (menu.user.id !== interaction.user.id) {
        return menu.reply({ content: "this is not your help menu.", flags: MessageFlags.Ephemeral }).catch(() => {});
      }

      if (menu.customId === "help_home") {
        return menu.update(homePayload(resolvedClient, modules, total, serverCount)).catch(() => {});
      }

      if (menu.customId !== "help_module") return;

      const index = modules.findIndex((m) => m.id === menu.values?.[0]);
      if (index < 0) {
        return menu.reply({ content: "that section is not available.", flags: MessageFlags.Ephemeral }).catch(() => {});
      }
      return menu.update(modulePayload(modules[index], modules, index)).catch(() => {});
    });

    collector.on("end", () => {
      interaction.editReply(homePayload(resolvedClient, modules, total, serverCount, true)).catch(() => {});
    });
  },
};
