const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  RoleSelectMenuBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  MessageFlags,
} = require("discord.js");

const { stripMassPings, NO_MENTIONS } = require("../utils/mentions");
const agent = require("../cogs/agent");

const { state, runner } = agent;

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  settings: "<:Settings:1525601248278216725>",
  warning: "<:lowwarning:1559014951975395351>",
  crown: "<:Holographic_owner_crown:1527401510487461969>",
  admin: "<:Admin_Badge:1527194281234665622>",
  think: "<:Brain:1560402629014716558>",
};

const COLOR = 0x7c7ce0;
const V2_E = MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral;

const WARNING_TEXT =
  'chromed can make mistakes and may fuck your server up. please make your prompts richer because chromed WILL mess up on poor prompts and 10% in general. you can undo any fixes by saying "undo what I said."';

const UNDO_RE = runner.UNDO_RE; // shared with chat pings in events/messageCreate.js

function truncate(text, max = 180) {
  const str = String(text || "");
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
}

function errBox(m) {
  return new ContainerBuilder().setAccentColor(0xff3b3b)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`${E.error} ${m}`));
}

function okBox(m) {
  return new ContainerBuilder().setAccentColor(0x57f287)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`${E.success} ${m}`));
}

async function replyEmbed(interaction, embed, ephemeral = false) {
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply({ embeds: [embed] }).catch(() => {});
  }
  return interaction.reply({ embeds: [embed], ephemeral }).catch(() => {});
}

function lockedEmbed() {
  return new EmbedBuilder()
    .setColor(0xff0000)
    .setTitle(`${E.error} agent locked`)
    .setDescription(
      "you need to be an admin / server owner, or have a role allowed with `/agent verify`.\n" +
      "ask an admin to run `/agent verify` to turn it on for roles."
    );
}

async function sendText(interaction, text) {
  const clean = stripMassPings(String(text || "").trim() || "…");
  const chunks = clean.match(/[\s\S]{1,1850}/g) || [clean];
  await interaction.editReply({ content: chunks[0], allowedMentions: NO_MENTIONS });
  for (let i = 1; i < chunks.length && i < 4; i++) {
    await interaction.followUp({ content: chunks[i], allowedMentions: NO_MENTIONS });
  }
}

async function awaitNext(interaction, userId, time, filterFn) {
  let msg;
  try { msg = await interaction.fetchReply(); } catch { return null; }
  return new Promise(resolve => {
    const col = msg.createMessageComponentCollector({
      time,
      max: 1,
      filter: i => i.user.id === userId && (!filterFn || filterFn(i)),
    });
    col.on("collect", i => resolve(i));
    col.on("end", (_, reason) => { if (reason === "time") resolve(null); });
  });
}

/* ────────────────────────────────────────────────────────────
   /agent ai
   ──────────────────────────────────────────────────────────── */

async function handleAI(interaction, client) {
  const prompt = String(interaction.options.getString("prompt") || "").trim();
  if (!interaction.guild) {
    return replyEmbed(interaction, new EmbedBuilder().setColor(0xff0000).setTitle(`${E.error} server only`).setDescription("the agent only works inside a server."), true);
  }

  const guild = interaction.guild;
  const member = guild.members.cache.get(interaction.user.id) || await guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member) {
    return replyEmbed(interaction, new EmbedBuilder().setColor(0xff0000).setTitle(`${E.error} nope`).setDescription("i can't find your member in this server."), true);
  }

  const cfg = state.getConfig(client, guild.id);
  if (!state.canUseAgent(member, guild, cfg)) {
    return replyEmbed(interaction, lockedEmbed(), true);
  }

  await interaction.deferReply().catch(() => {});

  /* natural language undo: "undo what I said" */
  if (UNDO_RE.test(prompt)) {
    const res = await runner.undoLastRun({ client, guild, state });
    return sendText(interaction, res.lines.join("\n"));
  }

  /* live progress while the agent works */
  let progressChain = Promise.resolve();
  let lastProgressAt = 0;
  const onProgress = (p) => {
    const latest = p?.actions?.slice(-3).join("; ");
    if (!latest) return;
    const now = Date.now();
    if (now - lastProgressAt < 1200) return;
    lastProgressAt = now;
    progressChain = progressChain
      .then(() => interaction.editReply({
        content: stripMassPings(`-# on it... ${latest}`).slice(0, 1900),
        allowedMentions: NO_MENTIONS,
      }))
      .catch(() => {});
  };

  try {
    const out = await runner.runAgent({ guild, member, prompt, verified: Boolean(cfg.verified), onProgress });
    let text = String(out.text || "nothing changed.").trim();
    if (out.undo?.length) {
      state.pushRun(client, guild.id, {
        userId: interaction.user.id,
        prompt,
        text: truncate(text, 500),
        actions: out.actions,
        undo: out.undo,
      });
      text += `\n-# say "undo what I said" or use \`/agent undo\` to undo this.`;
    }
    await progressChain;
    return sendText(interaction, text);
  } catch (err) {
    await progressChain;
    console.error("[agent]", err.message);
    return replyEmbed(
      interaction,
      new EmbedBuilder()
        .setColor(0xff0000)
        .setTitle(`${E.error} agent failed`)
        .setDescription(`\`${truncate(err.message, 300)}\`\n-# try again in a sec.`)
    );
  }
}

/* ────────────────────────────────────────────────────────────
   /agent verify
   ──────────────────────────────────────────────────────────── */

async function handleVerify(interaction, client) {
  if (!interaction.guild) {
    return replyEmbed(interaction, new EmbedBuilder().setColor(0xff0000).setTitle(`${E.error} server only`).setDescription("run this in a server."));
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
  const guild = interaction.guild;
  const member = await guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member || !state.canVerify(member, guild)) {
    return interaction.editReply({ components: [errBox("you need administrator or manage server to verify the agent.")], flags: V2_E }).catch(() => {});
  }
  const userId = interaction.user.id;

  /* 1. warning first */
  const warn = new ContainerBuilder().setAccentColor(0xfaa61a);
  warn.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${E.warning} before you turn the agent on`));
  warn.addTextDisplayComponents(new TextDisplayBuilder().setContent(WARNING_TEXT));
  warn.addTextDisplayComponents(new TextDisplayBuilder().setContent("-# this lets admins and any roles you pick tell chromed to change channels, roles, permissions and other server stuff."));
  warn.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("agent_yes").setLabel("i understand, continue").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("agent_no").setLabel("cancel").setStyle(ButtonStyle.Secondary)
  ));
  await interaction.editReply({ components: [warn], flags: V2_E }).catch(() => {});

  const press = await awaitNext(interaction, userId, 60_000, i => i.customId === "agent_yes" || i.customId === "agent_no");
  if (!press) {
    return interaction.editReply({ components: [errBox("timed out. agent was not turned on.")], flags: V2_E }).catch(() => {});
  }
  if (press.customId !== "agent_yes") {
    return press.update({ components: [errBox("cancelled. agent was not turned on.")], flags: V2_E }).catch(() => {});
  }
  await press.deferUpdate().catch(() => {});

  /* 2. pick roles */
  const roleMenu = new RoleSelectMenuBuilder()
    .setCustomId("agent_roles")
    .setPlaceholder("pick roles that can use the agent (optional)")
    .setMinValues(0)
    .setMaxValues(10);
  const skipRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("agent_skip_roles").setLabel("admins only (skip)").setStyle(ButtonStyle.Secondary)
  );
  const picker = new ContainerBuilder().setAccentColor(COLOR)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${E.settings} who can use the agent?`))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent("admins and the server owner can always use it. pick extra roles below, or press skip for admins only."))
    .addActionRowComponents(new ActionRowBuilder().addComponents(roleMenu), skipRow);
  await interaction.editReply({ components: [picker], flags: V2_E }).catch(() => {});

  const pick = await awaitNext(interaction, userId, 120_000, i => i.customId === "agent_roles" || i.customId === "agent_skip_roles");
  if (!pick) {
    return interaction.editReply({ components: [errBox("timed out. run /agent verify again.")], flags: V2_E }).catch(() => {});
  }
  const roles = pick.customId === "agent_roles" ? [...(pick.values || [])].slice(0, 10) : [];
  await pick.deferUpdate().catch(() => {});

  state.setConfig(client, guild.id, {
    verified: true,
    enabled: true,
    roles,
    verifiedBy: userId,
    verifiedAt: Date.now(),
  });

  const list = roles.length ? roles.map(r => `<@&${r}>`).join(", ") : "admins only (no extra roles)";
  const done = new ContainerBuilder().setAccentColor(0x57f287)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${E.success} agent verified`))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `agent is now on for admins and: ${list}\n` +
      `use \`/agent ai prompt:...\` or just ping me in chat like \`@chromed make me a channel\`.\n` +
      `undo with \`/agent undo\` or just say "undo what I said".`
    ));
  return interaction.editReply({ components: [done], flags: V2_E }).catch(() => {});
}

/* ────────────────────────────────────────────────────────────
   /agent undo
   ──────────────────────────────────────────────────────────── */

async function handleUndo(interaction, client) {
  if (!interaction.guild) {
    return replyEmbed(interaction, new EmbedBuilder().setColor(0xff0000).setTitle(`${E.error} server only`).setDescription("run this in a server."), true);
  }
  const guild = interaction.guild;
  const member = guild.members.cache.get(interaction.user.id) || await guild.members.fetch(interaction.user.id).catch(() => null);
  const cfg = state.getConfig(client, guild.id);
  if (!member || !state.canUseAgent(member, guild, cfg)) {
    return replyEmbed(interaction, lockedEmbed(), true);
  }
  await interaction.deferReply().catch(() => {});
  const res = await runner.undoLastRun({ client, guild, state });
  return sendText(interaction, res.lines.join("\n"));
}

/* ────────────────────────────────────────────────────────────
   /agent status + disable
   ──────────────────────────────────────────────────────────── */

async function handleStatus(interaction, client) {
  if (!interaction.guild) {
    return replyEmbed(interaction, new EmbedBuilder().setColor(0xff0000).setTitle(`${E.error} server only`).setDescription("run this in a server."));
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
  const guild = interaction.guild;
  const cfg = state.getConfig(client, guild.id);
  const pending = state.pendingRuns(client, guild.id);
  const last = pending[pending.length - 1] || null;
  const roles = cfg.roles?.length ? cfg.roles.map(r => `<@&${r}>`).join(", ") : "none (admins only)";

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`${E.ai} agent status`)
    .addFields(
      { name: "verified", value: cfg.verified ? `${E.success} yes` : `${E.error} no`, inline: true },
      { name: "role access", value: cfg.enabled ? "on" : "off", inline: true },
      { name: "undo available", value: pending.length ? `${pending.length} change set(s)` : "nothing to undo", inline: true },
      { name: "roles allowed", value: roles },
      { name: "last change", value: last ? `${truncate(last.prompt, 80)} · <t:${Math.floor(last.at / 1000)}:R>` : "none" }
    )
    .setFooter({ text: "admins and the server owner can always use /agent ai or ping chromed in chat" });

  return interaction.editReply({ embeds: [embed] }).catch(() => {});
}

async function handleDisable(interaction, client) {
  if (!interaction.guild) {
    return replyEmbed(interaction, new EmbedBuilder().setColor(0xff0000).setTitle(`${E.error} server only`).setDescription("run this in a server."));
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
  const guild = interaction.guild;
  const member = await guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member || !state.canVerify(member, guild)) {
    return interaction.editReply({ components: [errBox("you need administrator or manage server to disable the agent.")], flags: V2_E }).catch(() => {});
  }
  state.setConfig(client, guild.id, { verified: false, enabled: false, roles: [] });
  return interaction.editReply({
    components: [okBox("agent role access turned off. only admins and the server owner can use `/agent ai` now.")],
    flags: V2_E,
  }).catch(() => {});
}

/* ────────────────────────────────────────────────────────────
   COMMAND
   ──────────────────────────────────────────────────────────── */

module.exports = {
  data: new SlashCommandBuilder()
    .setName("agent")
    .setDescription("chromed's server agent — change your server with /agent ai or by pinging chromed")
    .setContexts([0, 1, 2])
    .setIntegrationTypes([0, 1])
    .addSubcommand(sub =>
      sub
        .setName("ai")
        .setDescription("tell chromed to change your server")
        .addStringOption(opt =>
          opt
            .setName("prompt")
            .setDescription("e.g. change the chat channel name to general")
            .setRequired(true)
            .setMaxLength(1500)
        )
    )
    .addSubcommand(sub =>
      sub.setName("verify").setDescription("turn on the agent and pick which roles can use it")
    )
    .addSubcommand(sub =>
      sub.setName("undo").setDescription('undo the last thing the agent changed ("undo what I said")')
    )
    .addSubcommand(sub =>
      sub.setName("status").setDescription("see agent access and undo info")
    )
    .addSubcommand(sub =>
      sub.setName("disable").setDescription("turn off role access for the agent")
    ),

  async execute(interaction, client) {
    const sub = interaction.options.getSubcommand(true);
    if (sub === "ai") return handleAI(interaction, client);
    if (sub === "verify") return handleVerify(interaction, client);
    if (sub === "undo") return handleUndo(interaction, client);
    if (sub === "status") return handleStatus(interaction, client);
    if (sub === "disable") return handleDisable(interaction, client);
  },
};
