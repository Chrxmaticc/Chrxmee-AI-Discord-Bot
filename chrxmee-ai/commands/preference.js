const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const {
  getPreferences,
  setPreferences,
  resetPreferences,
  normalizeHex,
} = require("../utils/preferences");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  settings: "<:Settings:1525601248278216725>",
  agree: "<:agreed:1525639597135237131>",
};

const STYLE_LABELS = {
  default: "default (no preferences)",
  cubed: "cubed (3D cube frame)",
  circular: "circular (rounded box)",
  text: "text only",
};

function styleLabel(style) {
  return STYLE_LABELS[style] || "default (no preferences)";
}

function prefsEmbed(user, prefs, title, description) {
  return new EmbedBuilder()
    .setColor(prefs.embedColor ? parseInt(prefs.embedColor, 16) : 0x7c7ce0)
    .setTitle(title)
    .setDescription(description)
    .setThumbnail(typeof user.displayAvatarURL === "function" ? user.displayAvatarURL() : null)
    .addFields(
      { name: "style", value: styleLabel(prefs.embedStyle), inline: true },
      { name: "embed color", value: prefs.embedColor ? `#${prefs.embedColor}` : "default", inline: true },
      { name: "yes/no colors", value: prefs.statusColors ? "calm green and red" : "custom color only", inline: true },
      { name: "AI embeds", value: prefs.aiEmbed ? "on" : "off", inline: true },
      { name: "AI temperature", value: `${prefs.temperature}`, inline: true },
      { name: "media consent", value: prefs.mediaConsent ? "allowed" : "not allowed", inline: true },
      { name: "private replies", value: prefs.privateReplies ? "on" : "off", inline: true }
    )
    .setFooter({ text: "/preference reset clears everything back to default" });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("preference")
    .setDescription("customize how chromed replies look and what you allow")
    .addSubcommand(sub =>
      sub.setName("view").setDescription("view your current preferences")
    )
    .addSubcommand(sub =>
      sub.setName("color").setDescription("set or reset your embed color")
        .addStringOption(opt =>
          opt.setName("hex").setDescription("hex color like ff0000 or #ff0000").setRequired(false).setMaxLength(7)
        )
        .addBooleanOption(opt =>
          opt.setName("reset").setDescription("go back to the default color").setRequired(false)
        )
    )
    .addSubcommand(sub =>
      sub.setName("style").setDescription("choose how command replies look for you")
        .addStringOption(opt =>
          opt.setName("style").setDescription("reply style").setRequired(true)
            .addChoices(
              { name: "default (no preferences)", value: "default" },
              { name: "cubed (3D cube frame)", value: "cubed" },
              { name: "circular (rounded box)", value: "circular" },
              { name: "text (plain text only)", value: "text" }
            )
        )
    )
    .addSubcommand(sub =>
      sub.setName("yes-no").setDescription("use a calm green for yes replies and a calm red for no replies")
        .addBooleanOption(opt =>
          opt.setName("enabled").setDescription("true = calm yes/no colors, false = always use your custom color").setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName("media-consent").setDescription("allow your name, avatar, and messages in quotes and generated media")
        .addBooleanOption(opt =>
          opt.setName("allowed").setDescription("true = allow, false = block").setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName("ai-embed").setDescription("choose if AI replies use embeds")
        .addBooleanOption(opt =>
          opt.setName("enabled").setDescription("true = embeds, false = plain text").setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName("temperature").setDescription("set your AI creativity level")
        .addNumberOption(opt =>
          opt.setName("value").setDescription("0.1 = safe, 2.0 = wild").setRequired(true).setMinValue(0.1).setMaxValue(2.0)
        )
    )
    .addSubcommand(sub =>
      sub.setName("private").setDescription("make slash command replies only visible to you")
        .addBooleanOption(opt =>
          opt.setName("enabled").setDescription("true = only you can see them").setRequired(true)
        )
    )
    .addSubcommand(sub =>
      sub.setName("reset").setDescription("reset all preferences to default")
    ),

  async execute(interaction, client) {
    const pool = client?.pool || interaction.client?.pool;
    const userId = interaction.user.id;
    const sub = interaction.options.getSubcommand();

    if (!pool) {
      return interaction.reply({ content: `${E.error} preferences are not available right now.`, flags: 64 }).catch(() => {});
    }

    let prefs = interaction.__prefs || await getPreferences(pool, userId);
    const replyPrefs = async (title, description) => {
      interaction.__prefs = prefs;
      return interaction.reply({ embeds: [prefsEmbed(interaction.user, prefs, title, description)] });
    };

    if (sub === "view") {
      return replyPrefs(`${E.settings} your preferences`, "these settings change how chromed replies look for you and which features can use your media.");
    }

    if (sub === "reset") {
      prefs = await resetPreferences(pool, userId);
      return replyPrefs(`${E.success} preferences reset`, "all your preferences are back to default. no preferences are active.");
    }

    if (sub === "color") {
      const rawHex = interaction.options.getString("hex");
      const shouldReset = interaction.options.getBoolean("reset") === true;
      if (shouldReset) {
        prefs = await setPreferences(pool, userId, { embedColor: null });
        return replyPrefs(`${E.success} embed color reset`, "your embeds now use the default color.");
      }
      if (!rawHex) {
        return interaction.reply({ content: `${E.error} give me a hex color like \`ff0000\` or use \`reset:true\`.`, flags: 64 });
      }
      const hex = normalizeHex(rawHex);
      if (!hex) {
        return interaction.reply({ content: `${E.error} that is not a 6-digit hex color. example: \`#ff0000\`.`, flags: 64 });
      }
      prefs = await setPreferences(pool, userId, { embedColor: hex });
      return replyPrefs(`${E.success} embed color updated`, `your embeds now use **#${hex}** in every command reply.`);
    }

    if (sub === "style") {
      const style = interaction.options.getString("style");
      prefs = await setPreferences(pool, userId, { embedStyle: style });
      const notes = {
        default: "your replies use normal embeds and boxes with no extra style.",
        cubed: "your replies now use a 3D cube frame with block edges and a ▣ mark on the title, in your color.",
        circular: "your replies now use rounded boxes with a colored bar, like the example. embeds become rounded boxes with your color on the bar.",
        text: "your command replies are sent as plain text instead of embeds.",
      };
      return replyPrefs(`${E.success} style updated`, notes[style] || "style saved.");
    }

    if (sub === "yes-no") {
      const enabled = interaction.options.getBoolean("enabled") === true;
      prefs = await setPreferences(pool, userId, { statusColors: enabled });
      const colorNote = prefs.embedColor ? `your custom color **#${prefs.embedColor}**` : "the default color";
      return replyPrefs(
        `${E.success} yes/no colors updated`,
        enabled
          ? "yes replies now use a calm green and no replies use a calm red, like the rounded box example."
          : `calm yes/no colors are off. ${colorNote} now shows on every reply, including yes and no replies.`
      );
    }

    if (sub === "media-consent") {
      const allowed = interaction.options.getBoolean("allowed") === true;
      prefs = await setPreferences(pool, userId, { mediaConsent: allowed });
      const text = allowed
        ? "**allowed**. other users can now use your name and avatar in quote cards and future generated media. set it to false to block again."
        : "**not allowed**. quote cards and other generated media cannot use your name or avatar for other users.";
      return replyPrefs(`${E.success} media consent updated`, text);
    }

    if (sub === "ai-embed") {
      const enabled = interaction.options.getBoolean("enabled") === true;
      prefs = await setPreferences(pool, userId, { aiEmbed: enabled });
      return replyPrefs(
        `${E.success} AI embed setting updated`,
        enabled
          ? "AI replies will be sent as embeds with your color and style."
          : "AI replies will be sent as plain text."
      );
    }

    if (sub === "temperature") {
      const value = interaction.options.getNumber("value");
      prefs = await setPreferences(pool, userId, { temperature: value });
      return replyPrefs(
        `${E.success} temperature updated`,
        `your AI temperature is now **${value}**. higher = more creative, lower = more focused.`
      );
    }

    if (sub === "private") {
      const enabled = interaction.options.getBoolean("enabled") === true;
      prefs = await setPreferences(pool, userId, { privateReplies: enabled });
      return replyPrefs(
        `${E.success} private replies updated`,
        enabled
          ? "slash command replies will now be **only visible to you**. prefix replies stay public."
          : "slash command replies are public again."
      );
    }

    return interaction.reply({ content: `${E.error} unknown preference.`, flags: 64 }).catch(() => {});
  },
};
