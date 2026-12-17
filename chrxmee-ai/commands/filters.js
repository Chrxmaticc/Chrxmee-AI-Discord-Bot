// commands/filters.js
// Apply built-in Lavalink filters and build your own saved filter presets.

const { SlashCommandBuilder, EmbedBuilder, escapeMarkdown } = require("discord.js");
const musicFilters = require("../utils/musicFilters");
const music = require("./music");

const COLOR = 0x7c7ce0;
const E = {
  filter: "<:Filter:1560402991985729662>",
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  settings: "<:Settings:1525601248278216725>",
  off: "<:off:1545571608897265726>",
};

const safe = (text, max = 100) => escapeMarkdown(String(text ?? "")).slice(0, max);

function okEmbed(description) {
  return new EmbedBuilder().setColor(COLOR).setDescription(description);
}

function errEmbed(description) {
  return new EmbedBuilder().setColor(0xff0000).setDescription(description);
}

function describeBuiltinInput(f) {
  return `${E.filter} **${safe(f.label, 60)}** — ${safe(f.description, 90)}`;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("filters")
    .setDescription("apply audio filters and build your own saved filters")
    .addSubcommand((s) =>
      s.setName("apply").setDescription("apply a built-in or custom audio filter")
        .addStringOption((o) => o.setName("name").setDescription("filter name (start typing)").setRequired(true).setAutocomplete(true))
    )
    .addSubcommand((s) =>
      s.setName("create").setDescription("make and save your own custom filter")
        .addStringOption((o) => o.setName("name").setDescription("name for your custom filter (2-24 characters)").setRequired(true).setMaxLength(24))
        .addStringOption((o) => o.setName("base").setDescription("optional built-in filter to start from (start typing)").setRequired(false).setAutocomplete(true))
        .addNumberOption((o) => o.setName("speed").setDescription("playback speed, 1 = normal (0.5-2)").setRequired(false).setMinValue(0.5).setMaxValue(2))
        .addNumberOption((o) => o.setName("pitch").setDescription("pitch, 1 = normal (0.5-2)").setRequired(false).setMinValue(0.5).setMaxValue(2))
        .addNumberOption((o) => o.setName("rate").setDescription("speed + pitch together, 1 = normal (0.5-2)").setRequired(false).setMinValue(0.5).setMaxValue(2))
        .addNumberOption((o) => o.setName("bass").setDescription("bass boost, 0 = none, 1 = strong (0-3)").setRequired(false).setMinValue(0).setMaxValue(3))
        .addNumberOption((o) => o.setName("treble").setDescription("treble boost, 0 = none, 1 = strong (0-3)").setRequired(false).setMinValue(0).setMaxValue(3))
        .addNumberOption((o) => o.setName("volume").setDescription("extra loudness multiplier, 1 = normal (0.1-3)").setRequired(false).setMinValue(0.1).setMaxValue(3))
        .addNumberOption((o) => o.setName("rotation").setDescription("head-spin speed in Hz, 0 = off (0-5)").setRequired(false).setMinValue(0).setMaxValue(5))
        .addNumberOption((o) => o.setName("tremolo").setDescription("wobbly volume depth, 0 = off (0-1)").setRequired(false).setMinValue(0).setMaxValue(1))
        .addNumberOption((o) => o.setName("vibrato").setDescription("wobbly pitch depth, 0 = off (0-1)").setRequired(false).setMinValue(0).setMaxValue(1))
        .addNumberOption((o) => o.setName("lowpass").setDescription("muffle highs: smoothing, 0 = off (0-100)").setRequired(false).setMinValue(0).setMaxValue(100))
        .addBooleanOption((o) => o.setName("karaoke").setDescription("turn down lead vocals").setRequired(false))
        .addBooleanOption((o) => o.setName("distortion").setDescription("add crunchy distortion").setRequired(false))
        .addBooleanOption((o) => o.setName("mono").setDescription("mix left and right into mono").setRequired(false))
    )
    .addSubcommand((s) =>
      s.setName("delete").setDescription("delete one of your custom filters")
        .addStringOption((o) => o.setName("name").setDescription("your custom filter (start typing)").setRequired(true).setAutocomplete(true))
    )
    .addSubcommand((s) => s.setName("list").setDescription("show all built-in filters and your custom filters")),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    const userId = interaction.user.id;
    const query = focused.value || "";
    const sub = interaction.options.getSubcommand(false);
    let choices = [];
    if (focused.name === "name") {
      choices = sub === "delete"
        ? musicFilters.filterChoices(interaction.client, userId, query, { builtinsOnly: false, customOnly: true, includeReset: false })
        : musicFilters.filterChoices(interaction.client, userId, query, { includeReset: true });
    } else if (focused.name === "base") {
      choices = musicFilters.filterChoices(interaction.client, userId, query, {
        builtinsOnly: true,
        customOnly: false,
        includeReset: false,
      });
    }
    return interaction.respond(choices.slice(0, 25)).catch(() => {});
  },

  async execute(interaction) {
    const client = interaction.client;
    const sub = interaction.options.getSubcommand();
    try {
      await interaction.deferReply();
    } catch {
      return;
    }

    if (sub === "apply") {
      const raw = interaction.options.getString("name");
      const filter = musicFilters.resolveFilter(client, interaction.user.id, raw);
      if (!filter) {
        return interaction.editReply({
          embeds: [errEmbed(`${E.error} unknown filter **${safe(raw, 40)}**. use a built-in filter or one of your custom filters.`)],
        });
      }
      const result = await music.applyFilterForInteraction(interaction, filter);
      if (!result.ok) return interaction.editReply({ embeds: [errEmbed(result.message)] });
      if (result.reset) {
        return interaction.editReply({ embeds: [okEmbed(`${E.filter} Applied: **All Filters Removed**`)] });
      }
      const desc = result.description ? `\n-# ${safe(result.description, 160)}` : "";
      return interaction.editReply({
        embeds: [okEmbed(`${E.filter} Applied: **${safe(result.label, 60)}**${desc}`)],
      });
    }

    if (sub === "create") {
      const rawName = interaction.options.getString("name");
      const options = {
        base: interaction.options.getString("base"),
        speed: interaction.options.getNumber("speed"),
        pitch: interaction.options.getNumber("pitch"),
        rate: interaction.options.getNumber("rate"),
        bass: interaction.options.getNumber("bass"),
        treble: interaction.options.getNumber("treble"),
        volume: interaction.options.getNumber("volume"),
        rotation: interaction.options.getNumber("rotation"),
        tremolo: interaction.options.getNumber("tremolo"),
        vibrato: interaction.options.getNumber("vibrato"),
        lowpass: interaction.options.getNumber("lowpass"),
        karaoke: interaction.options.getBoolean("karaoke"),
        distortion: interaction.options.getBoolean("distortion"),
        mono: interaction.options.getBoolean("mono"),
      };
      const built = musicFilters.buildCustomFilter(options);
      if (built.error) return interaction.editReply({ embeds: [errEmbed(`${E.error} ${built.error}`)] });
      const saved = musicFilters.addCustomFilter(client, interaction.user.id, rawName, built.filters);
      if (saved.error) return interaction.editReply({ embeds: [errEmbed(`${E.error} ${saved.error}`)] });

      const embed = new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(`${E.success} Custom Filter Saved`)
        .setDescription(
          `${E.filter} **${safe(saved.entry.name, 60)}**\n-# ${safe(saved.entry.summary, 200)}\n\n` +
          `apply it with \`/filters apply name:${safe(saved.entry.name, 24)}\` or \`/music filter type:${safe(saved.entry.name, 24)}\`.`
        )
        .setFooter({ text: `you can save up to ${musicFilters.MAX_CUSTOM_FILTERS} custom filters` });
      return interaction.editReply({ embeds: [embed] });
    }

    if (sub === "delete") {
      const raw = interaction.options.getString("name");
      const removed = musicFilters.deleteCustomFilter(client, interaction.user.id, raw);
      if (removed.error) return interaction.editReply({ embeds: [errEmbed(`${E.error} ${removed.error}`)] });
      return interaction.editReply({
        embeds: [okEmbed(`${E.off} deleted custom filter **${safe(removed.entry.name, 60)}**.`)],
      });
    }

    if (sub === "list") {
      const custom = musicFilters.getCustomFilters(client, interaction.user.id);
      const builtinLine = musicFilters.BUILTIN_FILTERS.map((f) => `\`${f.label}\``).join(" · ");
      const customLines = custom.length
        ? custom.map((f) => `${E.filter} **${safe(f.name, 40)}** — ${safe(f.summary || musicFilters.describeFilters(f.filters), 120)}`).join("\n")
        : "-# none yet. use `/filters create` to make one.";
      let description =
        `**Built-in (${musicFilters.BUILTIN_FILTERS.length}) + reset**\n${builtinLine}\n\n` +
        `**Your custom filters (${custom.length}/${musicFilters.MAX_CUSTOM_FILTERS})**\n${customLines}`;
      if (description.length > 3850) description = description.slice(0, 3840) + "\n…";
      const embed = new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(`${E.settings} Audio Filters`)
        .setDescription(description)
        .setFooter({ text: "apply with /filters apply or /music filter · custom filters are saved to your account" });
      return interaction.editReply({ embeds: [embed] });
    }

    return interaction.editReply({ embeds: [errEmbed(`${E.error} unknown subcommand.`)] });
  },
};
