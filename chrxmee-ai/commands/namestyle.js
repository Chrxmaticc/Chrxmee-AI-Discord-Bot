const {
  SlashCommandBuilder, PermissionFlagsBits, ContainerBuilder, TextDisplayBuilder,
  ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
} = require("discord.js");
const { REST } = require("@discordjs/rest");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  settings: "<:Settings:1525601248278216725>",
  crown: "<:Holographic_owner_crown:1527401510487461969>",
};

const V2 = MessageFlags.IsComponentsV2;
const V2_E = MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral;

const FONTS = [
  { id: 1, label: "Default", desc: "plain letters" },
  { id: 2, label: "Serif", desc: "classic serif letters" },
  { id: 3, label: "Script", desc: "handwritten style" },
  { id: 4, label: "Monospace", desc: "code style letters" },
  { id: 5, label: "Double", desc: "double-struck letters" },
  { id: 6, label: "Small Caps", desc: "small capital letters" },
  { id: 7, label: "Bubble", desc: "round bubble letters" },
  { id: 8, label: "Square", desc: "blocky square letters" },
  { id: 9, label: "Upside Down", desc: "flipped letters" },
  { id: 10, label: "Sinistre", desc: "tilted spooky letters" },
  { id: 11, label: "Leet", desc: "hacker numbers and letters" },
  { id: 12, label: "Fancy", desc: "decorated fancy letters" },
];

const EFFECTS = [
  { id: 1, label: "None", desc: "solid colors, no effect" },
  { id: 2, label: "Glow", desc: "soft glow around the name" },
  { id: 3, label: "Neon", desc: "bright neon outline" },
  { id: 4, label: "Shadow", desc: "dark drop shadow" },
  { id: 5, label: "Gradient", desc: "smooth blend of two colors" },
  { id: 6, label: "Rainbow", desc: "cycling rainbow colors" },
];

const COLOR_PRESETS = [
  { key: "purple", label: "purple", colors: [0x7c7ce0] },
  { key: "blue", label: "blue", colors: [0x5b7fd4] },
  { key: "calm-green", label: "calm green", colors: [0x8fc866] },
  { key: "mint", label: "mint", colors: [0x2ec4b6] },
  { key: "gold", label: "gold", colors: [0xffd166] },
  { key: "orange", label: "orange", colors: [0xff9f43] },
  { key: "pink", label: "pink", colors: [0xff69b4] },
  { key: "red", label: "red", colors: [0xff4d4d] },
  { key: "white", label: "white", colors: [0xffffff] },
  { key: "sunset", label: "sunset gradient", colors: [0xff7e5f, 0xfeb47b] },
  { key: "ocean", label: "ocean gradient", colors: [0x36d1dc, 0x5b86e5] },
  { key: "aurora", label: "aurora gradient", colors: [0x8fc866, 0x7c7ce0] },
];

const states = new Map();

function getState(guildId) {
  if (!states.has(guildId)) {
    states.set(guildId, {
      font: 1,
      effect: 1,
      colors: [...COLOR_PRESETS[0].colors],
      colorKey: COLOR_PRESETS[0].key,
      touched: false,
    });
  }
  return states.get(guildId);
}

function hexList(colors) {
  return colors.map((c) => `#${Number(c).toString(16).padStart(6, "0")}`).join(" → ");
}

function errBox(text) {
  return new ContainerBuilder()
    .setAccentColor(0xff3b3b)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`${E.error} ${text}`));
}

function buildPanel(guildId) {
  const state = getState(guildId);
  const font = FONTS.find((f) => f.id === state.font) || FONTS[0];
  const effect = EFFECTS.find((e) => e.id === state.effect) || EFFECTS[0];

  const c = new ContainerBuilder().setAccentColor(0x5b7fd4);
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${E.crown} name style`));
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `pick a font, an effect, and colors below. each pick applies right away.\n` +
    `-# font: **${font.label}** · effect: **${effect.label}** · colors: **${hexList(state.colors)}**` +
    (state.touched ? "" : "\n-# this changes chromed's name style in this server only.")
  ));

  c.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId("namestyle_font")
        .setPlaceholder("choose a font")
        .addOptions(FONTS.map((f) => ({
          label: f.label,
          value: String(f.id),
          description: f.desc,
          default: f.id === state.font,
        })))
    )
  );

  c.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId("namestyle_effect")
        .setPlaceholder("choose an effect")
        .addOptions(EFFECTS.map((e) => ({
          label: e.label,
          value: String(e.id),
          description: e.desc,
          default: e.id === state.effect,
        })))
    )
  );

  c.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId("namestyle_color")
        .setPlaceholder("choose colors")
        .addOptions(COLOR_PRESETS.map((p) => ({
          label: p.label,
          value: p.key,
          description: hexList(p.colors),
          default: p.key === state.colorKey,
        })))
    )
  );

  c.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("namestyle_reset")
        .setLabel("reset style")
        .setStyle(ButtonStyle.Danger)
    )
  );

  return c;
}

function restClient() {
  return new REST({ version: "10" }).setToken(process.env.BOT_TOKEN);
}

async function applyStyle(guildId, state) {
  let colors = state.colors.slice(0, 2);
  if (state.effect === 5 && colors.length < 2) colors = [colors[0], colors[0]];
  await restClient().patch(`/guilds/${guildId}/members/@me`, {
    body: {
      display_name_font_id: state.font,
      display_name_effect_id: state.effect,
      display_name_colors: colors,
    },
  });
}

async function resetStyle(guildId) {
  await restClient().patch(`/guilds/${guildId}/members/@me`, {
    body: {
      display_name_font_id: null,
      display_name_effect_id: null,
      display_name_colors: null,
    },
  });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("namestyle")
    .setDescription("set chromed's name style in this server with simple dropdowns"),

  async execute(interaction) {
    const guildId = interaction.guildId;
    const userId = interaction.user.id;

    const deferred = await interaction.deferReply({ flags: MessageFlags.Ephemeral })
      .then(() => true)
      .catch(() => interaction.deferReply().then(() => true).catch(() => false));
    if (!deferred && !interaction.deferred && !interaction.replied) {
      return interaction.reply({ components: [errBox("could not open the name style menu.")], flags: V2_E }).catch(() => {});
    }

    if (!guildId || !interaction.guild) {
      return interaction.editReply({ components: [errBox("this only works in a server.")], flags: V2_E }).catch(() => {});
    }

    let isAdmin = false;
    try {
      isAdmin = Boolean(
        interaction.memberPermissions?.has?.(PermissionFlagsBits.Administrator)
        || interaction.member?.permissions?.has?.(PermissionFlagsBits.Administrator)
      );
    } catch { isAdmin = false; }
    if (!isAdmin) {
      return interaction.editReply({
        components: [errBox("you need administrator permission to set name style.")],
        flags: V2_E,
      }).catch(() => {});
    }

    await interaction.editReply({ components: [buildPanel(guildId)], flags: V2_E }).catch(() => {});
    let msg = null;
    try { msg = await interaction.fetchReply(); } catch { msg = null; }
    if (!msg || typeof msg.createMessageComponentCollector !== "function") return;

    const collector = msg.createMessageComponentCollector({ time: 300000 });
    collector.on("collect", async (component) => {
      if (component.user.id !== userId) {
        return component.reply({ content: `${E.error} this menu is not for you.`, flags: 64 }).catch(() => {});
      }

      const state = getState(guildId);
      const before = { ...state, colors: [...state.colors] };
      try {
        if (component.customId === "namestyle_reset") {
          await resetStyle(guildId);
          state.font = 1;
          state.effect = 1;
          state.colors = [...COLOR_PRESETS[0].colors];
          state.colorKey = COLOR_PRESETS[0].key;
          state.touched = true;
        } else {
          const value = component.values?.[0];
          if (component.customId === "namestyle_font") {
            const id = Number(value);
            if (!FONTS.some((f) => f.id === id)) return component.deferUpdate().catch(() => {});
            state.font = id;
          } else if (component.customId === "namestyle_effect") {
            const id = Number(value);
            if (!EFFECTS.some((e) => e.id === id)) return component.deferUpdate().catch(() => {});
            state.effect = id;
          } else if (component.customId === "namestyle_color") {
            const preset = COLOR_PRESETS.find((p) => p.key === value);
            if (!preset) return component.deferUpdate().catch(() => {});
            state.colors = [...preset.colors];
            state.colorKey = preset.key;
          } else {
            return component.deferUpdate().catch(() => {});
          }
          state.touched = true;
          await applyStyle(guildId, state);
        }

        await component.update({ components: [buildPanel(guildId)], flags: V2 }).catch(() => {});
      } catch (err) {
        Object.assign(state, before);
        console.error("namestyle error:", err?.message || err);
        const note = errBox(`could not update name style: ${String(err?.message || err).slice(0, 160)}`);
        await component.reply({ components: [note], flags: V2_E }).catch(() => {});
      }
    });
  },
};
