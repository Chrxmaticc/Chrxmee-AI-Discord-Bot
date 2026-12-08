const {
  SlashCommandBuilder,
  EmbedBuilder,
  AttachmentBuilder,
  PermissionFlagsBits,
} = require("discord.js");

const { stripMassPings, NO_MENTIONS } = require("../utils/mentions");
const aiSettings = require("../cogs/ai/settings");
const { imagineUrl, referenceImageUrl, navyImage, fetchImage } = require("../cogs/ai/images");
const {
  callAI,
  buildSystemPrompt,
  MODELS,
  MODES,
  pickSmartModel,
  DEFAULT_MODEL,
  DEFAULT_MODE,
} = require("../events/messageCreate");
const { callVision } = require("../tools");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  settings: "<:Settings:1525601248278216725>",
  brain: "<:Brain:1560402629014716558>",
  off: "<:off:1545571608897265726>",
  on: "<:on:1545571641684135946>",
  timer: "<:Timer:1559004828733018203>",
  filter: "<:Filter:1560402991985729662>",
  speak: "<:reply:1560405605686972516>",
};

const COLOR = 0x7c7ce0;

const MODEL_CHOICES = [
  { name: "Auto — chromed picks the best model", value: "auto" },
  { name: "Genius — smart and thorough", value: "genius" },
  { name: "Speedster — fast and snappy", value: "speedster" },
  { name: "Thinker — deep reasoning", value: "thinker" },
  { name: "Creative — imaginative writing", value: "creative" },
  { name: "Efficient — short and light", value: "efficient" },
  { name: "Vision — image focused", value: "vision" },
  { name: "Agent — web research", value: "agent" },
];

const MODE_CHOICES = [
  { name: "Auto — use the default vibe", value: "auto" },
  { name: "🛡️ Unfiltered", value: "unfiltered" },
  { name: "🤪 Insane", value: "insane" },
  { name: "🎤 Comedian", value: "comedian" },
  { name: "🥷 Silent", value: "silent" },
  { name: "👻 Paranoid", value: "paranoid" },
  { name: "💔 Depressed", value: "depressed" },
  { name: "😤 Disappointed", value: "disappointed" },
  { name: "🍎 Teacher", value: "teacher" },
  { name: "✌️ Vibe", value: "vibe" },
  { name: "🕵️ Suspicious", value: "suspicious" },
];

/* ────────────────────────────────────────────────────────────
   HELPERS
   ──────────────────────────────────────────────────────────── */

function modelLabel(key) {
  return MODELS[key]?.label || "Auto";
}

function modeLabel(key) {
  return MODES[key]?.label || "Auto";
}

function truncate(text, max = 180) {
  const str = String(text || "");
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}

function canManageServer(interaction) {
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}

async function replyEmbed(interaction, embed) {
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply({ embeds: [embed] }).catch(() => {});
  }
  return interaction.reply({ embeds: [embed] }).catch(() => {});
}

async function sendChunks(interaction, text) {
  const clean = stripMassPings(String(text || "").trim() || "…");
  const chunks = clean.match(/[\s\S]{1,1850}/g) || [clean];
  await interaction.editReply({ content: chunks[0], allowedMentions: NO_MENTIONS });
  for (let i = 1; i < chunks.length && i < 5; i++) {
    await interaction.followUp({ content: chunks[i], allowedMentions: NO_MENTIONS });
  }
}

function getHistory(client, userId) {
  const data = client.memory.get(userId) || {};
  if (!Array.isArray(data.history)) data.history = [];
  return data.history;
}

function remember(client, userId, prompt, answer) {
  const data = client.memory.get(userId) || {};
  data.history = Array.isArray(data.history) ? data.history : [];
  data.history.push({ role: "user", content: prompt });
  data.history.push({ role: "assistant", content: answer });
  if (data.history.length > 30) data.history = data.history.slice(-30);
  client.memory.set(userId, data);
}

// Keep the legacy /model, /mode and personality stores in sync with /ai settings
// so a restart doesn't resurrect old values.
async function mirrorLegacy(pool, userId, patch) {
  try {
    if (patch.model !== undefined) {
      await pool.query(
        `INSERT INTO user_interactions (user_id, preferred_model) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET preferred_model = $2`,
        [userId, patch.model === "auto" ? DEFAULT_MODEL : patch.model]
      );
    }
    if (patch.mode !== undefined) {
      await pool.query(
        `INSERT INTO mode_interactions (user_id, preferred_mode) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET preferred_mode = $2`,
        [userId, patch.mode === "auto" ? DEFAULT_MODE : patch.mode]
      );
    }
    if (patch.custom_prompt !== undefined) {
      await pool.query(
        `INSERT INTO user_interactions (user_id, custom_prompt) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET custom_prompt = $2`,
        [userId, patch.custom_prompt]
      );
    }
  } catch (err) {
    console.error("[ai settings] legacy mirror failed:", err.message);
  }
}

async function prefsFor(interaction, prompt) {
  const prefs = await aiSettings.resolve(
    interaction.client.pool,
    interaction.user.id,
    interaction.guildId
  );

  const modelKey =
    prefs.model && MODELS[prefs.model]
      ? prefs.model
      : pickSmartModel(prompt || "", { modelExplicit: false, model: DEFAULT_MODEL }, null);

  const modeKey = prefs.mode && MODES[prefs.mode] ? prefs.mode : DEFAULT_MODE;

  return { ...prefs, modelKey, modeKey };
}

async function resolveSourceImage(interaction, { allowAvatar = true } = {}) {
  const attachment = interaction.options.getAttachment?.("image");
  if (attachment && (attachment.contentType || "").startsWith("image/")) {
    return attachment.url;
  }

  const url = interaction.options.getString?.("image_url");
  if (url && /^https?:\/\//i.test(url)) return url;

  const user = allowAvatar ? interaction.options.getUser?.("user") : null;
  if (user) return user.displayAvatarURL({ extension: "png", size: 512 });

  if (interaction.reference?.messageId) {
    try {
      const replied = await interaction.channel.messages.fetch(interaction.reference.messageId);
      const att = replied.attachments?.find((a) => (a.contentType || "").startsWith("image/"));
      if (att) return att.url;
    } catch {}
  }

  return null;
}

/* ────────────────────────────────────────────────────────────
   /ai ask + /ai do
   ──────────────────────────────────────────────────────────── */

async function handlePrompt(interaction, kind) {
  const prompt = interaction.options.getString(kind === "ask" ? "question" : "prompt");
  await interaction.deferReply();

  const imageUrl = await resolveSourceImage(interaction, { allowAvatar: kind === "ask" });
  const prefs = await prefsFor(interaction, prompt);

  const systemBase = buildSystemPrompt(
    prefs.modelKey,
    prefs.modeKey,
    prefs.customPrompt,
    "",
    false,
    null
  );
  const system =
    `${systemBase}\n\n# /ai ${kind}\n` +
    `this is an explicit /ai command from the user — ` +
    (kind === "ask"
      ? "answer their question directly."
      : "do whatever they asked, with any tool you have.") +
    ` keep it under 1800 characters.`;

  try {
    const history = getHistory(interaction.client, interaction.user.id);

    const answer = imageUrl
      ? await callVision({
          system,
          text: prompt,
          imageUrls: [imageUrl],
          temperature: 0.75,
          maxTokens: 1024,
        })
      : await callAI(
          prefs.modelKey,
          [
            { role: "system", content: system },
            ...history.slice(-10),
            { role: "user", content: prompt },
          ],
          0.75,
          1024
        );

    remember(interaction.client, interaction.user.id, prompt, answer);
    return sendChunks(interaction, answer);
  } catch (err) {
    console.error(`[ai ${kind}]`, err.message);
    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0xff0000)
        .setTitle(`${E.error} ai request failed`)
        .setDescription(`\`${truncate(err.message, 300)}\`\n-# try again in a sec.`)
    );
  }
}

/* ────────────────────────────────────────────────────────────
   /ai chat
   ──────────────────────────────────────────────────────────── */

async function handleChat(interaction) {
  const action = interaction.options.getString("action");
  const mode = interaction.options.getString("mode") || "solo";
  const userId = interaction.user.id;
  const client = interaction.client;

  const data = client.memory.get(userId) || { history: [] };

  if (action === "stop") {
    data.inChat = false;
    data.chatChannelId = null;
    client.memory.set(userId, data);
    return interaction.reply({
      content: `${E.success} chat session stopped.`,
      allowedMentions: NO_MENTIONS,
    });
  }

  data.inChat = true;
  data.chatMode = mode;
  data.chatChannelId = interaction.channelId;
  data.lastActivity = Date.now();
  data.history = Array.isArray(data.history) ? data.history : [];
  client.memory.set(userId, data);

  const modeText =
    mode === "solo"
      ? "solo mode — chromed only replies to you."
      : "group mode — chromed replies to everyone in this channel.";

  return interaction.reply({
    content:
      `${E.ai} **chat session started**\n` +
      `${E.speak} ${modeText}\n` +
      `just type normally. sessions auto-end after 3 minutes of silence.\n` +
      `-# use \`/ai chat action:stop\` when you're done.`,
    allowedMentions: NO_MENTIONS,
  });
}

/* ────────────────────────────────────────────────────────────
   /ai imagine
   ──────────────────────────────────────────────────────────── */

async function handleImagine(interaction) {
  const prompt = interaction.options.getString("prompt");
  await interaction.deferReply();

  // Navy first when the key exists (fewer rate limits), Pollinations otherwise.
  const navy = await navyImage(prompt);
  let url = navy?.url || imagineUrl(prompt);
  let image = await fetchImage(url);

  if (!image && navy?.url) {
    url = imagineUrl(prompt);
    image = await fetchImage(url);
  }

  const footer = navy?.model ? `generated with chromed ai · ${navy.model}` : "generated with pollinations ai";

  if (image) {
    const file = new AttachmentBuilder(image.buffer, { name: "imagine.png" });
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.ai} imagine`)
      .setDescription(`**${truncate(prompt, 200)}**`)
      .setImage("attachment://imagine.png")
      .setFooter({ text: footer });
    return interaction.editReply({ embeds: [embed], files: [file] }).catch(() => {});
  }

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`${E.ai} imagine`)
    .setDescription(`**${truncate(prompt, 200)}**`)
    .setImage(url)
    .setFooter({ text: footer });

  return interaction.editReply({ embeds: [embed] }).catch(() => {});
}

/* ────────────────────────────────────────────────────────────
   /ai edit
   ──────────────────────────────────────────────────────────── */

async function handleEdit(interaction) {
  const prompt = interaction.options.getString("prompt");
  await interaction.deferReply();

  const source = await resolveSourceImage(interaction);
  if (!source) {
    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0xff0000)
        .setTitle(`${E.error} no image to edit`)
        .setDescription(
          "attach an `image`, pass an `image_url`, mention a `user`, or reply to an image."
        )
    );
  }

  if (!process.env.NAVY_API_KEY) {
    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0xff0000)
        .setTitle(`${E.error} image editing is offline`)
        .setDescription("the bot owner needs to set `NAVY_API_KEY` in the environment.")
    );
  }

  const navy = await navyImage(prompt, { sourceUrl: source });
  const fallbackUrl = referenceImageUrl(prompt, source);
  let url = navy?.url || fallbackUrl;
  let image = await fetchImage(url);

  // Navy generated it but the hosted copy failed to download — try the classic API.
  if (!image && navy?.url) {
    url = fallbackUrl;
    image = await fetchImage(url);
  }

  const footer = navy?.model ? `edited with chromed ai · ${navy.model}` : "edited with chromed ai";

  if (image) {
    const file = new AttachmentBuilder(image.buffer, { name: "edited.png" });
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.ai} image edited`)
      .setDescription(`**${truncate(prompt, 200)}**`)
      .setImage("attachment://edited.png")
      .setFooter({ text: footer });
    return interaction.editReply({ embeds: [embed], files: [file] }).catch(() => {});
  }

  if (navy?.url && /^https?:\/\//i.test(navy.url)) {
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.ai} image edited`)
      .setDescription(`**${truncate(prompt, 200)}**`)
      .setImage(navy.url)
      .setFooter({ text: footer });
    return interaction.editReply({ embeds: [embed] }).catch(() => {});
  }

  return replyEmbed(
    interaction,
    new EmbedBuilder()
      .setColor(0xff0000)
      .setTitle(`${E.error} edit failed`)
      .setDescription("couldn't edit that image right now. try again in a bit, or try a smaller image.")
  );
}

/* ────────────────────────────────────────────────────────────
   /ai user ...
   ──────────────────────────────────────────────────────────── */

async function handleUserSettings(interaction, sub) {
  const pool = interaction.client.pool;
  const userId = interaction.user.id;

  if (sub === "show") {
    const user = await aiSettings.getUser(pool, userId);
    const server = await aiSettings.getServer(pool, interaction.guildId);

    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.settings} your ai settings`)
      .addFields(
        { name: "model", value: `\`${user.model}\` — ${modelLabel(user.model)}`, inline: true },
        { name: "mode", value: `\`${user.mode}\` — ${modeLabel(user.mode)}`, inline: true },
        { name: "vision", value: user.vision ? `${E.on} **on**` : `${E.off} **off**`, inline: true },
        {
          name: "custom personality",
          value: user.custom_prompt ? `\`${truncate(user.custom_prompt, 900)}\`` : "*none*",
        },
        {
          name: "server defaults",
          value: interaction.guildId
            ? `model \`${server.default_model}\` · mode \`${server.default_mode}\` · vision ${
                server.vision ? "**on**" : "**off**"
              }`
            : "*not in a server*",
        }
      )
      .setFooter({
        text: "vision is OFF by default — chromed won't reply to images until you enable it",
      });
    return replyEmbed(interaction, embed);
  }

  if (sub === "vision") {
    const enabled = interaction.options.getBoolean("enabled");
    await aiSettings.setUser(pool, userId, { vision: enabled });
    const embed = new EmbedBuilder()
      .setColor(enabled ? 0x57f287 : 0xed4245)
      .setTitle(enabled ? `${E.on} vision enabled` : `${E.off} vision disabled`)
      .setDescription(
        enabled
          ? "chromed will now look at and reply to images you send."
          : "chromed will ignore images you send until you enable vision again."
      )
      .setFooter({ text: "this only affects automatic image replies in chat" });
    return replyEmbed(interaction, embed);
  }

  if (sub === "model") {
    const model = interaction.options.getString("model");
    await aiSettings.setUser(pool, userId, { model });
    await mirrorLegacy(pool, userId, { model });
    const data = interaction.client.memory.get(userId) || {};
    data.model = model === "auto" ? DEFAULT_MODEL : model;
    data.modelExplicit = model !== "auto";
    interaction.client.memory.set(userId, data);

    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${E.success} model set`)
        .setDescription(`your model is now \`${model}\` — ${modelLabel(model)}`)
    );
  }

  if (sub === "mode") {
    const mode = interaction.options.getString("mode");
    await aiSettings.setUser(pool, userId, { mode });
    await mirrorLegacy(pool, userId, { mode });
    const data = interaction.client.memory.get(userId) || {};
    if (mode !== "auto") data.mode = mode;
    interaction.client.memory.set(userId, data);

    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${E.success} mode set`)
        .setDescription(`your mode is now \`${mode}\` — ${modeLabel(mode)}`)
    );
  }

  if (sub === "personality") {
    const clear = interaction.options.getBoolean("clear") || false;
    const prompt = (interaction.options.getString("prompt") || "").trim();

    if (!prompt && !clear) {
      return replyEmbed(
        interaction,
        new EmbedBuilder()
          .setColor(0xff0000)
          .setTitle(`${E.error} nothing to set`)
          .setDescription("give me a `prompt`, or set `clear` to true to remove it.")
      );
    }

    const custom_prompt = clear ? "" : prompt.slice(0, 1000);
    await aiSettings.setUser(pool, userId, { custom_prompt });
    await mirrorLegacy(pool, userId, { custom_prompt });

    const data = interaction.client.memory.get(userId) || {};
    data.customPrompt = clear ? "" : prompt.slice(0, 1000);
    interaction.client.memory.set(userId, data);

    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(clear ? `${E.success} personality cleared` : `${E.success} personality saved`)
        .setDescription(clear ? "back to default chromed." : `\`${truncate(prompt, 900)}\``)
    );
  }

  if (sub === "reset") {
    await aiSettings.setUser(pool, userId, {
      model: "auto",
      mode: "auto",
      vision: false,
      custom_prompt: "",
    });
    await mirrorLegacy(pool, userId, { model: "auto", mode: "auto", custom_prompt: "" });

    const data = interaction.client.memory.get(userId) || {};
    data.model = DEFAULT_MODEL;
    data.modelExplicit = false;
    data.mode = DEFAULT_MODE;
    data.customPrompt = "";
    interaction.client.memory.set(userId, data);

    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${E.success} reset`)
        .setDescription(`model, mode and personality reset. vision is **off** again.`)
    );
  }
}

/* ────────────────────────────────────────────────────────────
   /ai server ...
   ──────────────────────────────────────────────────────────── */

async function handleServerSettings(interaction, sub) {
  const pool = interaction.client.pool;
  const guildId = interaction.guildId;

  if (!guildId) {
    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0xff0000)
        .setTitle(`${E.error} server only`)
        .setDescription("run this in a server.")
    );
  }

  if (sub === "show") {
    const server = await aiSettings.getServer(pool, guildId);
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle(`${E.settings} server ai settings`)
      .addFields(
        {
          name: "default model",
          value: `\`${server.default_model}\` — ${modelLabel(server.default_model)}`,
          inline: true,
        },
        {
          name: "default mode",
          value: `\`${server.default_mode}\` — ${modeLabel(server.default_mode)}`,
          inline: true,
        },
        {
          name: "vision",
          value: server.vision ? `${E.on} **on**` : `${E.off} **off**`,
          inline: true,
        }
      )
      .setFooter({
        text: "vision is OFF by default — chromed never replies to images unless enabled",
      });
    return replyEmbed(interaction, embed);
  }

  if (!canManageServer(interaction)) {
    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0xff0000)
        .setTitle(`${E.error} nope`)
        .setDescription("you need **manage server** to change server ai settings.")
    );
  }

  if (sub === "vision") {
    const enabled = interaction.options.getBoolean("enabled");
    await aiSettings.setServer(pool, guildId, { vision: enabled });

    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(enabled ? 0x57f287 : 0xed4245)
        .setTitle(enabled ? `${E.on} server vision enabled` : `${E.off} server vision disabled`)
        .setDescription(
          enabled
            ? "chromed will now look at and reply to images sent in this server."
            : "chromed will ignore images in this server until vision is enabled again."
        )
    );
  }

  if (sub === "model") {
    const model = interaction.options.getString("model");
    await aiSettings.setServer(pool, guildId, { default_model: model });
    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${E.success} default model set`)
        .setDescription(`server default is now \`${model}\` — ${modelLabel(model)}`)
    );
  }

  if (sub === "mode") {
    const mode = interaction.options.getString("mode");
    await aiSettings.setServer(pool, guildId, { default_mode: mode });
    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${E.success} default mode set`)
        .setDescription(`server default is now \`${mode}\` — ${modeLabel(mode)}`)
    );
  }

  if (sub === "reset") {
    await aiSettings.setServer(pool, guildId, {
      default_model: "auto",
      default_mode: "auto",
      vision: false,
    });
    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${E.success} reset`)
        .setDescription("server defaults cleared and vision is **off**.")
    );
  }
}

/* ────────────────────────────────────────────────────────────
   /ai help
   ──────────────────────────────────────────────────────────── */

async function handleHelp(interaction) {
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`${E.ai} chromed ai`)
    .setDescription(
      [
        `**talk**`,
        `\`/ai ask\` — ask anything, optionally with an image`,
        `\`/ai do\` — one prompt, any task`,
        `\`/ai chat\` — start or stop a continuous chat session`,
        `\`/ai imagine\` — generate an image from a prompt`,
        `\`/ai edit\` — edit an image you attach, link, or reply to`,
        ``,
        `**your settings**`,
        `\`/ai user show\` — see your model, mode, vision + personality`,
        `\`/ai user vision\` — turn image replies on/off (**off by default**)`,
        `\`/ai user model\` · \`/ai user mode\` — pick how chromed talks`,
        `\`/ai user personality\` — custom instructions`,
        `\`/ai user reset\` — back to defaults`,
        ``,
        `**server settings** (manage server)`,
        `\`/ai server show\` — server defaults`,
        `\`/ai server vision\` — allow image replies server-wide (**off by default**)`,
        `\`/ai server model\` · \`/ai server mode\` — defaults for everyone`,
        `\`/ai server reset\` — back to defaults`,
        ``,
        `-# chromed never responds to images automatically unless vision is activated.`,
      ].join("\n")
    )
    .setFooter({ text: "chromed · ai" });

  return replyEmbed(interaction, embed);
}

/* ────────────────────────────────────────────────────────────
   COMMAND
   ──────────────────────────────────────────────────────────── */

module.exports = {
  data: new SlashCommandBuilder()
    .setName("ai")
    .setDescription("chromed's all-in-one ai — ask, chat, edit images, imagine, settings")
    .setContexts([0, 1, 2])
    .setIntegrationTypes([0, 1])

    .addSubcommand((sub) =>
      sub
        .setName("ask")
        .setDescription("ask chromed anything")
        .addStringOption((opt) =>
          opt.setName("question").setDescription("your question").setRequired(true)
        )
        .addAttachmentOption((opt) =>
          opt.setName("image").setDescription("optional image to ask about").setRequired(false)
        )
        .addStringOption((opt) =>
          opt.setName("image_url").setDescription("optional image url").setRequired(false)
        )
    )

    .addSubcommand((sub) =>
      sub
        .setName("do")
        .setDescription("do anything with ai — one prompt, any task")
        .addStringOption((opt) =>
          opt.setName("prompt").setDescription("what should chromed do?").setRequired(true)
        )
        .addAttachmentOption((opt) =>
          opt.setName("image").setDescription("optional image for the task").setRequired(false)
        )
        .addStringOption((opt) =>
          opt.setName("image_url").setDescription("optional image url").setRequired(false)
        )
    )

    .addSubcommand((sub) =>
      sub
        .setName("chat")
        .setDescription("start or stop a continuous chat session")
        .addStringOption((opt) =>
          opt
            .setName("action")
            .setDescription("start or stop")
            .setRequired(true)
            .addChoices({ name: "start", value: "start" }, { name: "stop", value: "stop" })
        )
        .addStringOption((opt) =>
          opt
            .setName("mode")
            .setDescription("who should chromed reply to?")
            .setRequired(false)
            .addChoices(
              { name: "Solo (only you)", value: "solo" },
              { name: "Group (everyone in the channel)", value: "group" }
            )
        )
    )

    .addSubcommand((sub) =>
      sub
        .setName("imagine")
        .setDescription("generate an image from a prompt")
        .addStringOption((opt) =>
          opt.setName("prompt").setDescription("what to imagine").setRequired(true)
        )
    )

    .addSubcommand((sub) =>
      sub
        .setName("edit")
        .setDescription("edit an image with ai")
        .addStringOption((opt) =>
          opt.setName("prompt").setDescription("how should it change?").setRequired(true)
        )
        .addAttachmentOption((opt) =>
          opt.setName("image").setDescription("image to edit").setRequired(false)
        )
        .addStringOption((opt) =>
          opt.setName("image_url").setDescription("image url to edit").setRequired(false)
        )
        .addUserOption((opt) =>
          opt.setName("user").setDescription("use someone's avatar").setRequired(false)
        )
    )

    .addSubcommandGroup((group) =>
      group
        .setName("user")
        .setDescription("your personal ai settings")
        .addSubcommand((sub) => sub.setName("show").setDescription("see your ai settings"))
        .addSubcommand((sub) =>
          sub
            .setName("vision")
            .setDescription("reply to images? (off by default)")
            .addBooleanOption((opt) =>
              opt.setName("enabled").setDescription("on or off").setRequired(true)
            )
        )
        .addSubcommand((sub) =>
          sub
            .setName("model")
            .setDescription("pick your ai model")
            .addStringOption((opt) =>
              opt
                .setName("model")
                .setDescription("which model")
                .setRequired(true)
                .addChoices(...MODEL_CHOICES)
            )
        )
        .addSubcommand((sub) =>
          sub
            .setName("mode")
            .setDescription("pick your ai vibe")
            .addStringOption((opt) =>
              opt
                .setName("mode")
                .setDescription("which mode")
                .setRequired(true)
                .addChoices(...MODE_CHOICES)
            )
        )
        .addSubcommand((sub) =>
          sub
            .setName("personality")
            .setDescription("custom instructions for chromed")
            .addStringOption((opt) =>
              opt.setName("prompt").setDescription("how should chromed act?").setRequired(false)
            )
            .addBooleanOption((opt) =>
              opt.setName("clear").setDescription("remove your custom personality").setRequired(false)
            )
        )
        .addSubcommand((sub) => sub.setName("reset").setDescription("reset your ai settings"))
    )

    .addSubcommandGroup((group) =>
      group
        .setName("server")
        .setDescription("server-wide ai settings (manage server)")
        .addSubcommand((sub) => sub.setName("show").setDescription("see server ai settings"))
        .addSubcommand((sub) =>
          sub
            .setName("vision")
            .setDescription("reply to images server-wide? (off by default)")
            .addBooleanOption((opt) =>
              opt.setName("enabled").setDescription("on or off").setRequired(true)
            )
        )
        .addSubcommand((sub) =>
          sub
            .setName("model")
            .setDescription("default model for the server")
            .addStringOption((opt) =>
              opt
                .setName("model")
                .setDescription("which model")
                .setRequired(true)
                .addChoices(...MODEL_CHOICES)
            )
        )
        .addSubcommand((sub) =>
          sub
            .setName("mode")
            .setDescription("default mode for the server")
            .addStringOption((opt) =>
              opt
                .setName("mode")
                .setDescription("which mode")
                .setRequired(true)
                .addChoices(...MODE_CHOICES)
            )
        )
        .addSubcommand((sub) => sub.setName("reset").setDescription("reset server ai settings"))
    )

    .addSubcommand((sub) => sub.setName("help").setDescription("how to use /ai")),

  async execute(interaction) {
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand(true);

    if (group === "user" || group === "server") {
      if (!interaction.deferred && !interaction.replied) {
        await interaction.deferReply({ ephemeral: true }).catch(() => {});
      }
      try {
        if (group === "user") return await handleUserSettings(interaction, sub);
        return await handleServerSettings(interaction, sub);
      } catch (err) {
        console.error(`[ai settings ${group}/${sub}]`, err);
        return replyEmbed(
          interaction,
          new EmbedBuilder()
            .setColor(0xff0000)
            .setTitle(`${E.error} settings failed`)
            .setDescription(`\`${truncate(err.message, 300)}\``)
        );
      }
    }

    if (sub === "help") {
      return handleHelp(interaction);
    }

    if (sub === "ask" || sub === "do") {
      return handlePrompt(interaction, sub);
    }

    if (sub === "chat") {
      return handleChat(interaction);
    }

    if (sub === "imagine") {
      return handleImagine(interaction);
    }

    if (sub === "edit") {
      return handleEdit(interaction);
    }
  },
};
