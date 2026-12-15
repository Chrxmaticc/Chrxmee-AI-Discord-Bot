// cogs/tickets/index.js
// Shared ticket store, panel builder, form flow, and close/transcript helpers.

const crypto = require("crypto");
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder,
  PermissionFlagsBits,
  ChannelType,
} = require("discord.js");

const COLOR = 0x7c7ce0;

const PRIORITIES = {
  low: "🟢 low",
  medium: "🟡 medium",
  high: "🟠 high",
  urgent: "🔴 urgent",
};

const DEFAULT_WELCOME = "welcome to your ticket, {mention}. support will be with you shortly.";
const DEFAULT_PING = "ayo the staff is needed wake tf up {role}";

function parseQuestions(raw) {
  if (Array.isArray(raw)) {
    return raw.map((q) => String(q).trim()).filter(Boolean).slice(0, 5);
  }
  if (typeof raw !== "string") return [];
  const text = raw.trim();
  if (!text) return [];
  if (text.startsWith("[")) {
    try {
      const arr = JSON.parse(text);
      if (Array.isArray(arr)) return parseQuestions(arr);
    } catch {}
  }
  return text.split(/[,\n]/).map((q) => q.trim()).filter(Boolean).slice(0, 5);
}

function boolType(value, fallback) {
  if (typeof value === "boolean") return value;
  const text = String(value ?? "").toLowerCase();
  if (text === "text" || text === "false" || text === "0") return false;
  if (text === "embed" || text === "true" || text === "1") return true;
  return fallback;
}

function normalizeCategory(row) {
  if (!row) return null;
  return {
    ...row,
    questions: parseQuestions(row.questions),
    welcome_type: boolType(row.welcome_type, true),
    ping_type: boolType(row.ping_type, false),
  };
}

async function getSettings(pool, guildId) {
  const res = await pool.query(`SELECT * FROM ticket_settings WHERE guild_id = $1`, [String(guildId)]);
  return res.rows[0] || null;
}

async function getCategories(pool, guildId) {
  const res = await pool.query(
    `SELECT * FROM ticket_categories WHERE guild_id = $1 ORDER BY name`,
    [String(guildId)]
  );
  return res.rows.map(normalizeCategory);
}

async function getCategory(pool, guildId, categoryId) {
  const res = await pool.query(
    `SELECT * FROM ticket_categories WHERE guild_id = $1 AND category_id = $2`,
    [String(guildId), String(categoryId)]
  );
  return normalizeCategory(res.rows[0]);
}

async function getOpenTicketForUser(pool, guildId, userId, categoryId) {
  const res = await pool.query(
    `SELECT * FROM ticket_channels
     WHERE guild_id = $1 AND user_id = $2 AND category_id = $3 AND status = 'open'
     LIMIT 1`,
    [String(guildId), String(userId), String(categoryId)]
  );
  return res.rows[0] || null;
}

async function getTicketByChannel(pool, guildId, channelId) {
  const res = await pool.query(
    `SELECT * FROM ticket_channels
     WHERE channel_id = $1 AND guild_id = $2 AND status = 'open'`,
    [String(channelId), String(guildId)]
  );
  return res.rows[0] || null;
}

async function getTicketByChannelAnyStatus(pool, channelId) {
  const res = await pool.query(
    `SELECT * FROM ticket_channels WHERE channel_id = $1`,
    [String(channelId)]
  );
  return res.rows[0] || null;
}

async function getPanel(pool, guildId) {
  const res = await pool.query(`SELECT * FROM ticket_panels WHERE guild_id = $1`, [String(guildId)]);
  return res.rows[0] || null;
}

async function savePanel(pool, panel) {
  await pool.query(
    `INSERT INTO ticket_panels
      (guild_id, channel_id, message_id, title, description, placeholder, color, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
     ON CONFLICT (guild_id) DO UPDATE SET
       channel_id = EXCLUDED.channel_id,
       message_id = EXCLUDED.message_id,
       title = EXCLUDED.title,
       description = EXCLUDED.description,
       placeholder = EXCLUDED.placeholder,
       color = EXCLUDED.color,
       updated_at = NOW()`,
    [
      String(panel.guild_id),
      String(panel.channel_id),
      panel.message_id ? String(panel.message_id) : null,
      panel.title || null,
      panel.description || null,
      panel.placeholder || null,
      panel.color || "7c7ce0",
    ]
  );
}

async function createPending(pool, { guildId, userId, categoryId, answers = [] }) {
  await pool.query(`DELETE FROM ticket_pending WHERE created_at < NOW() - INTERVAL '1 hour'`);
  const token = crypto.randomBytes(8).toString("hex");
  await pool.query(
    `INSERT INTO ticket_pending (token, guild_id, user_id, category_id, answers)
     VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [token, String(guildId), String(userId), String(categoryId), JSON.stringify(answers)]
  );
  return token;
}

async function getPending(pool, token) {
  if (!token) return null;
  const res = await pool.query(`SELECT * FROM ticket_pending WHERE token = $1`, [String(token)]);
  const row = res.rows[0];
  if (!row) return null;
  const created = new Date(row.created_at).getTime();
  if (!Number.isFinite(created) || Date.now() - created > 15 * 60 * 1000) {
    await pool.query(`DELETE FROM ticket_pending WHERE token = $1`, [String(token)]).catch(() => {});
    return null;
  }
  if (!Array.isArray(row.answers)) row.answers = [];
  return row;
}

async function updatePendingAnswers(pool, token, answers) {
  await pool.query(
    `UPDATE ticket_pending SET answers = $1::jsonb WHERE token = $2`,
    [JSON.stringify(Array.isArray(answers) ? answers : []), String(token)]
  );
}

async function deletePending(pool, token) {
  await pool.query(`DELETE FROM ticket_pending WHERE token = $1`, [String(token)]).catch(() => {});
}

function colorInt(hex, fallback = COLOR) {
  const n = parseInt(String(hex || "").replace("#", ""), 16);
  return Number.isFinite(n) ? n : fallback;
}

function isStaff(member, category, guild, permissions) {
  if (!member) return false;
  if (guild?.ownerId && member.id === guild.ownerId) return true;
  const perms = permissions || member.permissions;
  if (perms?.has?.(PermissionFlagsBits.Administrator) || perms?.has?.(PermissionFlagsBits.ManageChannels)) {
    return true;
  }
  if (category?.support_role_id) {
    const roleId = String(category.support_role_id);
    if (member.roles?.cache?.has?.(roleId)) return true;
    if (Array.isArray(member.roles) && member.roles.includes(roleId)) return true;
  }
  return false;
}

function buildCategoryOption(cat) {
  const option = new StringSelectMenuOptionBuilder()
    .setLabel(String(cat.name || "ticket").replace(/\s+/g, " ").slice(0, 100))
    .setValue(String(cat.category_id))
    .setDescription(String(cat.description || `open a ${cat.name || "support"} ticket`).replace(/\s+/g, " ").slice(0, 100));
  if (cat.emoji) {
    try { option.setEmoji(cat.emoji); } catch {}
  }
  return option;
}

function buildPanelMessage(panel, categories = []) {
  if (!Array.isArray(categories)) categories = [];
  const embed = new EmbedBuilder()
    .setColor(colorInt(panel?.color))
    .setTitle((panel?.title || "support tickets").slice(0, 256))
    .setDescription((panel?.description || "pick a category below to open a ticket.").slice(0, 4096));
  const components = [];
  if (categories.length) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId("ticket_panel_select")
      .setPlaceholder((panel?.placeholder || "open a ticket").slice(0, 150))
      .addOptions(categories.filter((c) => c && c.category_id).slice(0, 25).map(buildCategoryOption));
    components.push(new ActionRowBuilder().addComponents(menu));
  } else {
    embed.addFields({ name: "no categories", value: "an admin needs to add one with `/ticket category add`." });
  }
  return { embeds: [embed], components };
}

async function refreshPanel(client, guildId) {
  const pool = client?.pool;
  if (!pool) return false;
  const panel = await getPanel(pool, guildId).catch(() => null);
  if (!panel || !panel.channel_id || !panel.message_id) return false;
  const guild = client.guilds.cache.get(String(guildId));
  if (!guild) return false;
  const channel = await guild.channels.fetch(panel.channel_id).catch(() => null);
  if (!channel) return false;
  const msg = await channel.messages.fetch(panel.message_id).catch(() => null);
  if (!msg) return false;
  const categories = await getCategories(pool, guildId);
  await msg.edit(buildPanelMessage(panel, categories)).catch(() => {});
  return true;
}

async function postOrUpdatePanel(client, guild, channel, options = {}) {
  const pool = client.pool;
  const existing = await getPanel(pool, guild.id);
  const panel = {
    guild_id: guild.id,
    channel_id: channel.id,
    message_id: null,
    title: options.title || existing?.title || "support tickets",
    description: options.description || existing?.description || "pick a category below to open a ticket.",
    placeholder: options.placeholder || existing?.placeholder || "open a ticket",
    color: String(options.color || existing?.color || "7c7ce0").replace("#", ""),
  };
  const categories = await getCategories(pool, guild.id);

  if (existing && String(existing.channel_id) === String(channel.id) && existing.message_id) {
    const old = await channel.messages.fetch(existing.message_id).catch(() => null);
    if (old) {
      await old.edit(buildPanelMessage(panel, categories));
      panel.message_id = old.id;
      await savePanel(pool, panel);
      return { message: old, updated: true };
    }
  }

  const msg = await channel.send(buildPanelMessage(panel, categories));
  panel.message_id = msg.id;
  await savePanel(pool, panel);
  return { message: msg, updated: false };
}

function replaceTicketVars(str, { guild, member, category, priority, answersText }) {
  const values = {
    "{mention}": `<@${member.id}>`,
    "{user}": member.user?.username || member.username || "user",
    "{server}": guild?.name || "server",
    "{role}": category?.support_role_id ? `<@&${category.support_role_id}>` : "staff",
    "{category}": category?.name || "ticket",
    "{priority}": PRIORITIES[priority] || priority || "medium",
    "{answers}": answersText || "",
  };
  return String(str || "").replace(/\{(mention|user|server|role|category|priority|answers)\}/gi, (m) => {
    return values[m.toLowerCase()] ?? m;
  });
}

function answerFields(category, answers) {
  const questions = parseQuestions(category?.questions);
  return questions.map((q, i) => ({
    name: String(q || `question ${i + 1}`).slice(0, 256),
    value: String(answers?.[i] || "no answer").slice(0, 1024),
    inline: false,
  }));
}

function answersText(category, answers) {
  const questions = parseQuestions(category?.questions);
  return questions.map((q, i) => `${q}: ${answers?.[i] || "no answer"}`).join("\n");
}

function buildWelcomePayload(category, guild, member, priority, answers) {
  const atext = answersText(category, answers);
  const msg = replaceTicketVars(category.welcome_message || DEFAULT_WELCOME, {
    guild, member, category, priority, answersText: atext,
  });
  const fields = answerFields(category, answers);
  let content;
  const embeds = [];

  if (category.welcome_type) {
    const embed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle("ticket opened")
      .setDescription(msg.slice(0, 4096))
      .addFields({ name: "priority", value: PRIORITIES[priority] || PRIORITIES.medium, inline: true })
      .setFooter({ text: "use the buttons or /ticket close when done" });
    if (fields.length) embed.addFields(...fields);
    embeds.push(embed);
  } else {
    content = msg.slice(0, 2000);
    if (fields.length) {
      embeds.push(
        new EmbedBuilder()
          .setColor(COLOR)
          .setTitle("ticket form")
          .addFields(...fields)
      );
    }
  }

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("ticket_close").setLabel("close").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("ticket_claim").setLabel("claim").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("ticket_unclaim").setLabel("unclaim").setStyle(ButtonStyle.Secondary)
  );
  return { content, embeds, components: [row] };
}

function buildPingPayload(category, guild, member, priority) {
  const msg = replaceTicketVars(category.ping_message || DEFAULT_PING, {
    guild, member, category, priority,
  });
  if (category.ping_type) {
    return { embeds: [new EmbedBuilder().setColor(0xFFA500).setDescription(msg.slice(0, 4096))] };
  }
  return { content: msg.slice(0, 2000) };
}

function buildPriorityRow(token) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`ticket_priority:${token}`)
    .setPlaceholder("select a priority")
    .addOptions(
      Object.entries(PRIORITIES).map(([value, label]) => ({ label, value }))
    );
  return new ActionRowBuilder().addComponents(menu);
}

async function findLogChannel(guild, settings) {
  if (!settings?.log_channel_id) return null;
  return guild.channels.cache.get(String(settings.log_channel_id))
    || await guild.channels.fetch(String(settings.log_channel_id)).catch(() => null);
}

async function createTicket({ client, guild, member, category, settings, priority, answers = [] }) {
  const pool = client.pool;
  priority = PRIORITIES[priority] ? priority : "medium";
  const safeUser = (member.user?.username || "user").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 20) || "user";
  const channelName = `${priority}-${safeUser}`.slice(0, 100);
  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: member.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
      ],
    },
  ];
  if (category.support_role_id) {
    overwrites.push({
      id: category.support_role_id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ManageMessages,
      ],
    });
  }

  const ticketChannel = await guild.channels.create({
    name: channelName,
    type: ChannelType.GuildText,
    parent: category.parent_id || undefined,
    permissionOverwrites: overwrites,
    reason: `ticket opened by ${member.user?.tag || member.id}`,
  });

  await pool.query(
    `INSERT INTO ticket_channels
      (guild_id, channel_id, user_id, category_id, priority, answers)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
    [
      String(guild.id),
      String(ticketChannel.id),
      String(member.id),
      String(category.category_id),
      priority,
      JSON.stringify(Array.isArray(answers) ? answers : []),
    ]
  );

  await ticketChannel.send(buildWelcomePayload(category, guild, member, priority, answers)).catch(() => {});
  await ticketChannel.send(buildPingPayload(category, guild, member, priority)).catch(() => {});

  const logChannel = await findLogChannel(guild, settings);
  if (logChannel) {
    const logEmbed = new EmbedBuilder()
      .setColor(COLOR)
      .setTitle("ticket opened")
      .addFields(
        { name: "ticket", value: `<#${ticketChannel.id}>`, inline: true },
        { name: "category", value: String(category.name || "ticket").slice(0, 256), inline: true },
        { name: "priority", value: PRIORITIES[priority] || priority, inline: true },
        { name: "opened by", value: `<@${member.id}>`, inline: true }
      )
      .setTimestamp();
    const fields = answerFields(category, answers);
    if (fields.length) logEmbed.addFields(...fields);
    await logChannel.send({ embeds: [logEmbed] }).catch(() => {});
  }

  return ticketChannel;
}

async function beginTicketFlow(interaction, client, category, settings) {
  const pool = client.pool;
  if (!settings || !settings.enabled) {
    return interaction.reply({ content: "tickets are disabled in this server.", ephemeral: true }).catch(() => {});
  }

  const existing = await getOpenTicketForUser(pool, interaction.guildId, interaction.user.id, category.category_id);
  if (existing) {
    return interaction.reply({
      content: `you already have an open ticket for **${category.name}**: <#${existing.channel_id}>`,
      ephemeral: true,
    }).catch(() => {});
  }

  const questions = parseQuestions(category.questions);
  const token = await createPending(pool, {
    guildId: interaction.guildId,
    userId: interaction.user.id,
    categoryId: category.category_id,
    answers: [],
  });

  if (questions.length) {
    const modal = new ModalBuilder()
      .setCustomId(`ticket_form:${token}`)
      .setTitle(String(category.form_title || `${category.name} ticket`).slice(0, 45));
    const inputs = questions.slice(0, 5).map((q, i) =>
      new TextInputBuilder()
        .setCustomId(`q_${i}`)
        .setLabel(String(q).slice(0, 45) || `question ${i + 1}`)
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(500)
    );
    modal.addComponents(inputs.map((input) => new ActionRowBuilder().addComponents(input)));
    return interaction.showModal(modal);
  }

  return interaction.reply({
    content: "select a priority to open your ticket:",
    components: [buildPriorityRow(token)],
    ephemeral: true,
  }).catch(() => {});
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildTranscriptHtml({ guild, channel, ticket, category, settings, messages, closedBy }) {
  const rows = messages.map((m) => {
    const files = m.attachments?.size
      ? `<div class="files">attachments: ${[...m.attachments.values()].map((a) => escapeHtml(a.url)).join(", ")}</div>`
      : "";
    const content = escapeHtml(m.cleanContent || m.content || "[embed or attachment]");
    return `<div class="msg"><div class="meta"><b>${escapeHtml(m.author?.tag || "unknown")}</b> <span>${escapeHtml(m.createdAt?.toISOString?.() || "")}</span></div><pre>${content}</pre>${files}</div>`;
  }).join("\n");
  const answers = answerFields(category, ticket.answers || [])
    .map((f) => `<li><b>${escapeHtml(f.name)}</b>: ${escapeHtml(f.value)}</li>`)
    .join("");
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(channel.name)} transcript</title>
<style>
body{font-family:system-ui,sans-serif;background:#1e1f22;color:#dbdee1;padding:24px}
h1{margin:0 0 8px} .info{color:#b5bac1;margin-bottom:16px}
.msg{border-left:3px solid #7c7ce0;padding:6px 12px;margin:8px 0;background:#2b2d31}
.meta span{color:#949ba4;font-size:12px}.msg pre{white-space:pre-wrap;font-family:inherit;margin:4px 0}
.files{color:#7c7ce0;font-size:12px}
</style></head><body>
<h1>${escapeHtml(guild.name)} - #${escapeHtml(channel.name)}</h1>
<div class="info">opened by &lt;@${escapeHtml(ticket.user_id)}&gt; · category: ${escapeHtml(category?.name || ticket.category_id)} · priority: ${escapeHtml(ticket.priority || "medium")} · closed by: ${escapeHtml(closedBy?.tag || closedBy?.username || "auto")}</div>
${answers ? `<h2>form answers</h2><ul>${answers}</ul>` : ""}
<h2>messages</h2>
${rows || "<p>no messages</p>"}
</body></html>`;
}

async function closeTicket(client, guild, channel, ticket, settings, opts = {}) {
  const pool = client.pool;
  const closedBy = opts.closedBy || null;
  const closedById = closedBy?.id || closedBy || null;
  const reason = opts.reason || "ticket closed";
  const category = await getCategory(pool, guild.id, ticket.category_id).catch(() => null);

  let transcriptUrl = ticket.transcript_url || null;
  let transcriptFile = null;
  if (settings?.transcript_enabled) {
    try {
      const fetched = await channel.messages.fetch({ limit: 200 });
      const messages = [...fetched.values()].sort((a, b) => a.createdAt - b.createdAt);
      const html = buildTranscriptHtml({
        guild, channel, ticket, category, settings, messages,
        closedBy: closedBy ? closedBy.user || closedBy : null,
      });
      transcriptFile = new AttachmentBuilder(Buffer.from(html, "utf8"), {
        name: `${channel.name}-transcript.html`,
      });
    } catch (err) {
      console.error("[tickets] transcript build failed:", err.message);
    }
  }

  const logChannel = await findLogChannel(guild, settings);
  if (logChannel) {
    const logEmbed = new EmbedBuilder()
      .setColor(0xff0000)
      .setTitle("ticket closed")
      .addFields(
        { name: "ticket", value: `#${channel.name}`, inline: true },
        { name: "opened by", value: ticket.user_id ? `<@${ticket.user_id}>` : "unknown", inline: true },
        { name: "closed by", value: closedById ? `<@${closedById}>` : "auto", inline: true },
        { name: "category", value: String(category?.name || ticket.category_id || "ticket").slice(0, 256), inline: true },
        { name: "priority", value: PRIORITIES[ticket.priority] || ticket.priority || "medium", inline: true },
        { name: "reason", value: String(reason).slice(0, 1024), inline: false }
      )
      .setTimestamp();
    const fields = answerFields(category, ticket.answers || []);
    if (fields.length) logEmbed.addFields(...fields);
    const payload = { embeds: [logEmbed] };
    if (transcriptFile) payload.files = [transcriptFile];
    const sent = await logChannel.send(payload).catch(() => null);
    if (sent && transcriptFile) transcriptUrl = sent.url;
  }

  // Rating is sent in DM because the ticket channel is about to be deleted.
  if (settings?.rating_enabled && ticket.user_id) {
    try {
      const user = await client.users.fetch(ticket.user_id);
      const row = new ActionRowBuilder().addComponents(
        [1, 2, 3, 4, 5].map((n) =>
          new ButtonBuilder()
            .setCustomId(`ticket_rate:${channel.id}:${n}`)
            .setLabel(`${n}⭐`)
            .setStyle(ButtonStyle.Secondary)
        )
      );
      await user.send({
        content: `how was your support in **${guild.name}**? rate your ticket:`,
        components: [row],
      }).catch(() => {});
    } catch {}
  }

  await pool.query(
    `UPDATE ticket_channels
     SET status = 'closed', closed_by = $1, closed_at = NOW(), transcript_url = $2
     WHERE channel_id = $3 AND guild_id = $4`,
    [closedById ? String(closedById) : null, transcriptUrl, String(channel.id), String(guild.id)]
  );
  await channel.delete(reason).catch(() => {});
}

module.exports = {
  COLOR,
  PRIORITIES,
  parseQuestions,
  normalizeCategory,
  getSettings,
  getCategories,
  getCategory,
  getOpenTicketForUser,
  getTicketByChannel,
  getTicketByChannelAnyStatus,
  getPanel,
  savePanel,
  createPending,
  getPending,
  updatePendingAnswers,
  deletePending,
  isStaff,
  buildCategoryOption,
  buildWelcomePayload,
  buildPingPayload,
  buildPanelMessage,
  refreshPanel,
  postOrUpdatePanel,
  buildPriorityRow,
  beginTicketFlow,
  createTicket,
  closeTicket,
  answerFields,
};
