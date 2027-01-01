// utils/reports.js
// Store and message builders for the /report system.

const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require("discord.js");

const COLOR = 0x5b7fd4;
const COLOR_OK = 0x57f287;
const COLOR_ERR = 0xff3b3b;

const DEFAULT_TYPES = [
  { name: "general", description: "general report" },
  { name: "user", description: "report a user" },
  { name: "message", description: "report a message" },
  { name: "other", description: "something else" },
];

const ensured = new WeakSet();

async function ensureTables(pool) {
  if (!pool || ensured.has(pool)) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS report_settings (
      guild_id BIGINT PRIMARY KEY,
      channel_id BIGINT,
      enabled BOOLEAN DEFAULT TRUE,
      ticket_enabled BOOLEAN DEFAULT TRUE,
      ticket_category_id TEXT,
      types_seeded BOOLEAN DEFAULT FALSE,
      updated_at TIMESTAMP DEFAULT NOW()
    );
    ALTER TABLE report_settings ADD COLUMN IF NOT EXISTS ticket_category_id TEXT;
    ALTER TABLE report_settings ADD COLUMN IF NOT EXISTS types_seeded BOOLEAN DEFAULT FALSE;
    CREATE TABLE IF NOT EXISTS report_types (
      id SERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      ping_role_id BIGINT,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (guild_id, name)
    );
    CREATE TABLE IF NOT EXISTS reports (
      id SERIAL PRIMARY KEY,
      guild_id BIGINT NOT NULL,
      reporter_id BIGINT NOT NULL,
      reported_user_id BIGINT,
      type TEXT DEFAULT 'general',
      reason TEXT,
      message_link TEXT,
      message_snippet TEXT,
      status TEXT DEFAULT 'open',
      ticket_channel_id BIGINT,
      created_at TIMESTAMP DEFAULT NOW()
    );
    ALTER TABLE reports ADD COLUMN IF NOT EXISTS message_snippet TEXT;
    ALTER TABLE reports ADD COLUMN IF NOT EXISTS ticket_channel_id BIGINT;
  `);
  ensured.add(pool);
}

function normalizeTypeName(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 40);
}

async function getSettings(pool, guildId) {
  await ensureTables(pool);
  const res = await pool.query(`SELECT * FROM report_settings WHERE guild_id = $1`, [String(guildId)]);
  return res.rows[0] || null;
}

async function seedDefaults(pool, guildId) {
  const count = await pool.query(
    `SELECT COUNT(*)::int AS c FROM report_types WHERE guild_id = $1`,
    [String(guildId)]
  );
  if ((count.rows[0]?.c || 0) > 0) return;
  for (const t of DEFAULT_TYPES) {
    await pool.query(
      `INSERT INTO report_types (guild_id, name, description) VALUES ($1, $2, $3)
       ON CONFLICT (guild_id, name) DO NOTHING`,
      [String(guildId), t.name, t.description]
    );
  }
}

async function ensureTypes(pool, guildId) {
  await ensureTables(pool);
  let settings = await getSettings(pool, guildId);
  if (!settings) {
    await pool.query(
      `INSERT INTO report_settings (guild_id, types_seeded) VALUES ($1, TRUE)
       ON CONFLICT (guild_id) DO NOTHING`,
      [String(guildId)]
    );
    await seedDefaults(pool, guildId);
    return getTypes(pool, guildId);
  }
  if (!settings.types_seeded) {
    await seedDefaults(pool, guildId);
    await pool.query(`UPDATE report_settings SET types_seeded = TRUE WHERE guild_id = $1`, [String(guildId)]);
  }
  return getTypes(pool, guildId);
}

async function getTypes(pool, guildId) {
  await ensureTables(pool);
  const res = await pool.query(
    `SELECT * FROM report_types WHERE guild_id = $1 ORDER BY name ASC`,
    [String(guildId)]
  );
  return res.rows;
}

async function getType(pool, guildId, name) {
  await ensureTables(pool);
  const res = await pool.query(
    `SELECT * FROM report_types WHERE guild_id = $1 AND name = $2`,
    [String(guildId), String(name)]
  );
  return res.rows[0] || null;
}

async function setChannel(pool, guildId, channelId) {
  await ensureTypes(pool, guildId);
  await pool.query(
    `UPDATE report_settings SET channel_id = $2, enabled = TRUE, updated_at = NOW() WHERE guild_id = $1`,
    [String(guildId), String(channelId)]
  );
}

async function setEnabled(pool, guildId, enabled) {
  await ensureTypes(pool, guildId);
  await pool.query(
    `UPDATE report_settings SET enabled = $2, updated_at = NOW() WHERE guild_id = $1`,
    [String(guildId), Boolean(enabled)]
  );
}

async function setTicketEnabled(pool, guildId, enabled) {
  await ensureTypes(pool, guildId);
  await pool.query(
    `UPDATE report_settings SET ticket_enabled = $2, updated_at = NOW() WHERE guild_id = $1`,
    [String(guildId), Boolean(enabled)]
  );
}

async function setTicketCategory(pool, guildId, categoryId) {
  await ensureTypes(pool, guildId);
  await pool.query(
    `UPDATE report_settings SET ticket_category_id = $2, updated_at = NOW() WHERE guild_id = $1`,
    [String(guildId), categoryId ? String(categoryId) : null]
  );
}

async function addType(pool, guildId, name, { pingRoleId, description } = {}) {
  await ensureTypes(pool, guildId);
  const existing = await getType(pool, guildId, name);
  if (existing) {
    const sets = [];
    const vals = [];
    if (pingRoleId !== undefined) {
      vals.push(pingRoleId ? String(pingRoleId) : null);
      sets.push(`ping_role_id = $${vals.length}`);
    }
    if (description !== undefined) {
      vals.push(description ? String(description) : null);
      sets.push(`description = $${vals.length}`);
    }
    if (sets.length) {
      vals.push(String(guildId), name);
      await pool.query(
        `UPDATE report_types SET ${sets.join(", ")} WHERE guild_id = $${vals.length - 1} AND name = $${vals.length}`,
        vals
      );
    }
    return { created: false, type: await getType(pool, guildId, name) };
  }
  await pool.query(
    `INSERT INTO report_types (guild_id, name, ping_role_id, description) VALUES ($1, $2, $3, $4)`,
    [String(guildId), name, pingRoleId ? String(pingRoleId) : null, description ? String(description) : null]
  );
  return { created: true, type: await getType(pool, guildId, name) };
}

async function setTypePing(pool, guildId, name, roleId) {
  await ensureTypes(pool, guildId);
  const existing = await getType(pool, guildId, name);
  if (!existing) {
    await pool.query(
      `INSERT INTO report_types (guild_id, name, ping_role_id) VALUES ($1, $2, $3)`,
      [String(guildId), name, roleId ? String(roleId) : null]
    );
    return { created: true, type: await getType(pool, guildId, name) };
  }
  await pool.query(
    `UPDATE report_types SET ping_role_id = $1 WHERE guild_id = $2 AND name = $3`,
    [roleId ? String(roleId) : null, String(guildId), name]
  );
  return { created: false, type: await getType(pool, guildId, name) };
}

async function removeType(pool, guildId, name) {
  await ensureTables(pool);
  const res = await pool.query(
    `DELETE FROM report_types WHERE guild_id = $1 AND name = $2 RETURNING *`,
    [String(guildId), String(name)]
  );
  return res.rows[0] || null;
}

async function createReport(pool, { guildId, reporterId, reportedUserId, type, reason, messageLink, messageSnippet }) {
  await ensureTables(pool);
  const res = await pool.query(
    `INSERT INTO reports (guild_id, reporter_id, reported_user_id, type, reason, message_link, message_snippet)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      String(guildId),
      String(reporterId),
      reportedUserId ? String(reportedUserId) : null,
      type || "general",
      reason,
      messageLink || null,
      messageSnippet || null,
    ]
  );
  return res.rows[0];
}

async function getReport(pool, guildId, id) {
  await ensureTables(pool);
  const res = await pool.query(
    `SELECT * FROM reports WHERE id = $1 AND guild_id = $2`,
    [Number(id), String(guildId)]
  );
  return res.rows[0] || null;
}

async function setReportTicket(pool, guildId, id, channelId) {
  await ensureTables(pool);
  await pool.query(
    `UPDATE reports SET ticket_channel_id = $3 WHERE id = $1 AND guild_id = $2`,
    [Number(id), String(guildId), String(channelId)]
  );
}

async function deleteReport(pool, id) {
  await ensureTables(pool);
  await pool.query(`DELETE FROM reports WHERE id = $1`, [Number(id)]).catch(() => {});
}

function buildReportLog({ report, reporter, target, type, ticketEnabled, guildName }) {
  const pingRole = type?.ping_role_id ? String(type.ping_role_id) : null;
  const typeName = type?.name || report.type || "general";
  const fields = [
    {
      name: "reporter",
      value: reporter ? `<@${reporter.id}> (${reporter.tag || reporter.username || "user"})` : `<@${report.reporter_id}>`,
      inline: true,
    },
    { name: "type", value: `${typeName}${type?.description ? ` — ${type.description}` : ""}`.slice(0, 256), inline: true },
    {
      name: "reported user",
      value: target ? `<@${target.id}> (${target.tag || target.username || "user"})` : "none",
      inline: true,
    },
  ];
  const messageBits = [];
  if (report.message_link) messageBits.push(String(report.message_link).slice(0, 400));
  if (report.message_snippet) messageBits.push(`> ${String(report.message_snippet).slice(0, 300)}`);
  if (messageBits.length) fields.push({ name: "message", value: messageBits.join("\n").slice(0, 1024), inline: false });
  fields.push({ name: "reason", value: String(report.reason || "none").slice(0, 1024), inline: false });

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`report #${report.id}`)
    .addFields(...fields)
    .setFooter({ text: `${guildName || "server"} · report #${report.id}` })
    .setTimestamp();

  const components = [];
  if (ticketEnabled) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`report_ticket:${report.id}`)
          .setLabel("open ticket")
          .setStyle(ButtonStyle.Secondary)
      )
    );
  }

  const payload = {
    embeds: [embed],
    components,
    allowedMentions: pingRole ? { parse: ["roles"], roles: [pingRole] } : { parse: [] },
  };
  if (pingRole) payload.content = `<@&${pingRole}>`;
  return payload;
}

function buildReportConfirm({ report, type, ticketEnabled }) {
  const embed = new EmbedBuilder()
    .setColor(COLOR_OK)
    .setDescription(`report #${report.id} sent to staff.${type?.name ? `\ntype: **${type.name}**` : ""}`);
  const components = [];
  if (ticketEnabled) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`report_ticket:${report.id}`)
          .setLabel("open a ticket")
          .setStyle(ButtonStyle.Secondary)
      )
    );
  }
  return { embeds: [embed], components };
}

module.exports = {
  COLOR,
  COLOR_OK,
  COLOR_ERR,
  DEFAULT_TYPES,
  ensureTables,
  normalizeTypeName,
  getSettings,
  ensureTypes,
  getTypes,
  getType,
  setChannel,
  setEnabled,
  setTicketEnabled,
  setTicketCategory,
  addType,
  setTypePing,
  removeType,
  createReport,
  getReport,
  setReportTicket,
  deleteReport,
  buildReportLog,
  buildReportConfirm,
};
