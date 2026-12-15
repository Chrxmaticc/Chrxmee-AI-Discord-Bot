const crypto = require("crypto");
const {
  SlashCommandBuilder,
  EmbedBuilder,
  PermissionFlagsBits,
  ChannelType,
  ActionRowBuilder,
  StringSelectMenuBuilder,
} = require("discord.js");

const tickets = require("../cogs/tickets");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  agree: "<:agreed:1525639597135237131>",
  angry: "<:angry_cry:1526029511882440744>",
  settings: "<:Settings:1525601248278216725>",
  ticket: "<:Channel:1531901854361849929>",
  crown: "<:Holographic_owner_crown:1527401510487461969>",
  lock: "<:lock:1530377198324945056>",
  unlock: "<:unlock:1530377714995826831>",
};

const COLOR = 0x7c7ce0;

function categoryEditOptions(sub) {
  return sub
    .addStringOption(opt => opt.setName("category_id").setDescription("category id (run /ticket category list)").setRequired(true))
    .addStringOption(opt => opt.setName("name").setDescription("new category name").setRequired(false))
    .addChannelOption(opt => opt.setName("parent").setDescription("new parent category").setRequired(false))
    .addRoleOption(opt => opt.setName("support_role").setDescription("new support role").setRequired(false))
    .addStringOption(opt => opt.setName("welcome_message").setDescription("welcome message: {mention} {user} {server} {category} {priority} {answers}").setRequired(false))
    .addBooleanOption(opt => opt.setName("welcome_type").setDescription("true for embed, false for text").setRequired(false))
    .addStringOption(opt => opt.setName("ping_message").setDescription("ping message: {role} {mention} {user} {server}").setRequired(false))
    .addBooleanOption(opt => opt.setName("ping_type").setDescription("true for embed, false for text").setRequired(false))
    .addStringOption(opt => opt.setName("questions").setDescription("comma-separated form questions (max 5, empty clears them)").setRequired(false))
    .addStringOption(opt => opt.setName("description").setDescription("short text shown in the category picker").setRequired(false))
    .addStringOption(opt => opt.setName("emoji").setDescription("emoji shown next to the category").setRequired(false))
    .addStringOption(opt => opt.setName("form_title").setDescription("title of the ticket form").setRequired(false));
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("ticket")
    .setDescription("manage support tickets")
    .setDMPermission(false)
    .addSubcommand(sub => sub.setName("setup").setDescription("(admin) initial ticket system setup")
      .addChannelOption(opt => opt.setName("log_channel").setDescription("channel for ticket logs").setRequired(true))
      .addBooleanOption(opt => opt.setName("enabled").setDescription("enable tickets").setRequired(false))
      .addIntegerOption(opt => opt.setName("auto_close_hours").setDescription("hours before auto-close (default 24)").setRequired(false).setMinValue(1).setMaxValue(168))
      .addBooleanOption(opt => opt.setName("rating_enabled").setDescription("enable rating after close").setRequired(false))
      .addBooleanOption(opt => opt.setName("transcript_enabled").setDescription("save transcripts").setRequired(false))
    )
    .addSubcommandGroup(group => group.setName("category").setDescription("manage ticket categories and forms")
      .addSubcommand(sub => sub.setName("add").setDescription("add a category with a custom form")
        .addStringOption(opt => opt.setName("name").setDescription("category name").setRequired(true))
        .addChannelOption(opt => opt.setName("parent").setDescription("parent category").setRequired(true))
        .addRoleOption(opt => opt.setName("support_role").setDescription("support role for this category").setRequired(true))
        .addStringOption(opt => opt.setName("welcome_message").setDescription("welcome message: {mention} {user} {server} {category} {priority} {answers}").setRequired(false))
        .addBooleanOption(opt => opt.setName("welcome_type").setDescription("true for embed, false for text").setRequired(false))
        .addStringOption(opt => opt.setName("ping_message").setDescription("ping message: {role} {mention} {user} {server}").setRequired(false))
        .addBooleanOption(opt => opt.setName("ping_type").setDescription("true for embed, false for text").setRequired(false))
        .addStringOption(opt => opt.setName("questions").setDescription("comma-separated form questions (max 5)").setRequired(false))
        .addStringOption(opt => opt.setName("description").setDescription("short text shown in the category picker").setRequired(false))
        .addStringOption(opt => opt.setName("emoji").setDescription("emoji shown next to the category").setRequired(false))
        .addStringOption(opt => opt.setName("form_title").setDescription("title of the ticket form").setRequired(false))
      )
      .addSubcommand(sub => categoryEditOptions(sub.setName("edit").setDescription("edit a category or its custom form")))
      .addSubcommand(sub => sub.setName("remove").setDescription("remove a category")
        .addStringOption(opt => opt.setName("category_id").setDescription("category id (run /ticket category list)").setRequired(true))
      )
      .addSubcommand(sub => sub.setName("list").setDescription("list all categories"))
    )
    .addSubcommand(sub => sub.setName("panel").setDescription("(admin) post or update the clickable ticket panel")
      .addChannelOption(opt => opt.setName("channel").setDescription("channel for the panel").setRequired(true))
      .addStringOption(opt => opt.setName("title").setDescription("panel title").setRequired(false))
      .addStringOption(opt => opt.setName("description").setDescription("panel description").setRequired(false))
      .addStringOption(opt => opt.setName("placeholder").setDescription("text shown in the category picker").setRequired(false))
      .addStringOption(opt => opt.setName("color").setDescription("hex color like 7c7ce0").setRequired(false))
    )
    .addSubcommand(sub => sub.setName("open").setDescription("open a ticket"))
    .addSubcommand(sub => sub.setName("close").setDescription("close the ticket in this channel"))
    .addSubcommand(sub => sub.setName("claim").setDescription("(support) claim this ticket"))
    .addSubcommand(sub => sub.setName("unclaim").setDescription("(support) unclaim this ticket"))
    .addSubcommand(sub => sub.setName("priority").setDescription("(support) set this ticket's priority")
      .addStringOption(opt => opt.setName("level").setDescription("new priority").setRequired(true)
        .addChoices(
          { name: "low", value: "low" },
          { name: "medium", value: "medium" },
          { name: "high", value: "high" },
          { name: "urgent", value: "urgent" },
        )
      )
    )
    .addSubcommand(sub => sub.setName("add").setDescription("add a user to this ticket")
      .addUserOption(opt => opt.setName("user").setDescription("user to add").setRequired(true))
    )
    .addSubcommand(sub => sub.setName("remove").setDescription("remove a user from this ticket")
      .addUserOption(opt => opt.setName("user").setDescription("user to remove").setRequired(true))
    )
    .addSubcommand(sub => sub.setName("tag").setDescription("add a tag to this ticket")
      .addStringOption(opt => opt.setName("tag").setDescription("tag name").setRequired(true))
    )
    .addSubcommand(sub => sub.setName("stats").setDescription("(admin) view ticket statistics"))
    .addSubcommand(sub => sub.setName("delete").setDescription("(admin) force delete a ticket")
      .addChannelOption(opt => opt.setName("channel").setDescription("ticket channel").setRequired(true))
    ),
  async execute(interaction, client) {
    const pool = client.pool;
    const sub = interaction.options.getSubcommand();
    const group = interaction.options.getSubcommandGroup(false);
    const guild = interaction.guild;
    const member = interaction.member;

    const isAdmin = member?.permissions?.has(PermissionFlagsBits.Administrator);

    const embedReply = (title, description, color = COLOR) =>
      interaction.reply({
        embeds: [new EmbedBuilder().setColor(color).setTitle(title).setDescription(description)],
        ephemeral: true,
      }).catch(() => {});

    // /ticket open must not be deferred so it can show a modal.
    if (sub === "open") {
      const settings = await tickets.getSettings(pool, guild.id);
      if (!settings || !settings.enabled) {
        return embedReply(`${E.error} disabled`, `${E.angry} tickets are disabled in this server.`, 0xff0000);
      }
      const categories = await tickets.getCategories(pool, guild.id);
      if (!categories.length) {
        return embedReply(`${E.error} no categories`, `${E.angry} ask an admin to add ticket categories first.`, 0xff0000);
      }
      if (categories.length === 1) {
        return tickets.beginTicketFlow(interaction, client, categories[0], settings);
      }

      const select = new StringSelectMenuBuilder()
        .setCustomId("ticket_open_cat")
        .setPlaceholder("select a category")
        .addOptions(categories.slice(0, 25).map(tickets.buildCategoryOption));
      const row = new ActionRowBuilder().addComponents(select);
      const catMsg = await interaction.reply({
        content: `${E.ticket} select a category to open a ticket:`,
        components: [row],
        ephemeral: true,
        fetchReply: true,
      }).catch(() => null);
      if (!catMsg) return;

      const collector = catMsg.createMessageComponentCollector({
        time: 60000,
        max: 1,
        filter: (i) => i.user.id === interaction.user.id,
      });
      collector.on("collect", async (selectInteraction) => {
        if (selectInteraction.user.id !== interaction.user.id) {
          return selectInteraction.reply({ content: `${E.error} that menu is not yours.`, ephemeral: true }).catch(() => {});
        }
        const category = categories.find(c => String(c.category_id) === String(selectInteraction.values[0]));
        if (!category) {
          return selectInteraction.reply({ content: `${E.error} category not found.`, ephemeral: true }).catch(() => {});
        }
        try {
          await tickets.beginTicketFlow(selectInteraction, client, category, settings);
        } catch (err) {
          console.error("[ticket] open flow failed:", err);
          await selectInteraction.reply({ content: `${E.error} something went wrong. try again.`, ephemeral: true }).catch(() => {});
        }
      });
      collector.on("end", () => { catMsg.edit({ components: [] }).catch(() => {}); });
      return;
    }

    try { await interaction.deferReply({ ephemeral: true }); }
    catch { try { await interaction.deferReply(); } catch {} }

    const sendEmbed = async (title, description, color = COLOR, ephemeral = true) => {
      const embed = new EmbedBuilder().setColor(color).setTitle(title).setDescription(description);
      return interaction.editReply({ embeds: [embed], ephemeral })
        .catch(() => interaction.followUp({ embeds: [embed], ephemeral }).catch(() => {}));
    };

    const getSettings = () => tickets.getSettings(pool, guild.id);
    const getCategory = (categoryId) => tickets.getCategory(pool, guild.id, categoryId);
    const getTicket = () => tickets.getTicketByChannel(pool, guild.id, interaction.channelId);

    // ── SETUP ─────────────────────────────────────────────
    if (sub === "setup") {
      if (!isAdmin) return sendEmbed(`${E.error} admin only`, `${E.angry} you need administrator permission.`, 0xff0000);
      const logChannel = interaction.options.getChannel("log_channel");
      if (logChannel.type !== ChannelType.GuildText) {
        return sendEmbed(`${E.error} bad log channel`, `${E.angry} pick a normal text channel for logs.`, 0xff0000);
      }
      const enabled = interaction.options.getBoolean("enabled") ?? true;
      const autoCloseHours = interaction.options.getInteger("auto_close_hours") ?? 24;
      const ratingEnabled = interaction.options.getBoolean("rating_enabled") ?? true;
      const transcriptEnabled = interaction.options.getBoolean("transcript_enabled") ?? true;
      await pool.query(
        `INSERT INTO ticket_settings (guild_id, enabled, log_channel_id, auto_close_hours, rating_enabled, transcript_enabled)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (guild_id) DO UPDATE SET
           enabled = EXCLUDED.enabled,
           log_channel_id = EXCLUDED.log_channel_id,
           auto_close_hours = EXCLUDED.auto_close_hours,
           rating_enabled = EXCLUDED.rating_enabled,
           transcript_enabled = EXCLUDED.transcript_enabled`,
        [guild.id, enabled, logChannel.id, autoCloseHours, ratingEnabled, transcriptEnabled]
      );
      return sendEmbed(
        `${E.success} tickets set up`,
        `tickets are **${enabled ? "enabled" : "disabled"}**.\nlog channel: <#${logChannel.id}>\nauto-close: **${autoCloseHours}h**\nrating: **${ratingEnabled ? "on" : "off"}**\ntranscripts: **${transcriptEnabled ? "on" : "off"}**\n\nnext: add categories, then post the panel with \`/ticket panel\`.`
      );
    }

    // ── PANEL ─────────────────────────────────────────────
    if (sub === "panel") {
      if (!isAdmin) return sendEmbed(`${E.error} admin only`, `${E.angry} you need administrator permission.`, 0xff0000);
      const settings = await getSettings();
      if (!settings) return sendEmbed(`${E.error} not set up`, `${E.angry} run \`/ticket setup\` first.`, 0xff0000);
      const categories = await tickets.getCategories(pool, guild.id);
      if (!categories.length) return sendEmbed(`${E.error} no categories`, `${E.angry} add one with \`/ticket category add\` first.`, 0xff0000);

      const channel = interaction.options.getChannel("channel");
      if (channel.type !== ChannelType.GuildText) {
        return sendEmbed(`${E.error} bad channel`, `${E.angry} pick a normal text channel for the panel.`, 0xff0000);
      }
      const colorRaw = interaction.options.getString("color");
      if (colorRaw && !/^#?[0-9a-fA-F]{6}$/.test(colorRaw.trim())) {
        return sendEmbed(`${E.error} bad color`, `${E.angry} color must be a 6-digit hex code like \`7c7ce0\`.`, 0xff0000);
      }
      try {
        const { message, updated } = await tickets.postOrUpdatePanel(client, guild, channel, {
          title: (interaction.options.getString("title") || "").trim() || undefined,
          description: (interaction.options.getString("description") || "").trim() || undefined,
          placeholder: (interaction.options.getString("placeholder") || "").trim() || undefined,
          color: colorRaw ? colorRaw.trim().replace("#", "") : undefined,
        });
        return sendEmbed(
          `${E.ticket} ticket panel`,
          `${updated ? "updated" : "posted"} the ticket panel in <#${message.channelId}>.\n[open panel](${message.url})`
        );
      } catch (err) {
        console.error("[ticket] panel error:", err);
        return sendEmbed(`${E.error} panel failed`, `i could not post the panel there. check my permissions.\n\`${String(err.message || err).slice(0, 200)}\``, 0xff0000);
      }
    }

    // ── CATEGORY ──────────────────────────────────────────
    if (group === "category") {
      if (!isAdmin) return sendEmbed(`${E.error} admin only`, `${E.angry} you need administrator permission.`, 0xff0000);

      if (sub === "add") {
        const name = interaction.options.getString("name").trim();
        if (!name) return sendEmbed(`${E.error} bad name`, `${E.angry} category name cannot be empty.`, 0xff0000);
        const parent = interaction.options.getChannel("parent");
        if (parent.type !== ChannelType.GuildCategory) {
          return sendEmbed(`${E.error} bad parent`, `${E.angry} pick a server category for the ticket channels.`, 0xff0000);
        }
        const supportRole = interaction.options.getRole("support_role");
        if (supportRole.id === guild.roles.everyone.id) {
          return sendEmbed(`${E.error} bad role`, `${E.angry} pick a real support role, not @everyone.`, 0xff0000);
        }
        const questions = tickets.parseQuestions(interaction.options.getString("questions") || "");
        const rawQuestions = interaction.options.getString("questions") || "";
        const welcomeMessage = (interaction.options.getString("welcome_message") || "welcome to your ticket, {mention}. support will be with you shortly.").trim()
          || "welcome to your ticket, {mention}. support will be with you shortly.";
        const welcomeType = interaction.options.getBoolean("welcome_type") ?? true;
        const pingMessage = (interaction.options.getString("ping_message") || "ayo the staff is needed wake tf up {role}").trim()
          || "ayo the staff is needed wake tf up {role}";
        const pingType = interaction.options.getBoolean("ping_type") ?? false;
        const description = (interaction.options.getString("description") || "").trim() || null;
        const emoji = (interaction.options.getString("emoji") || "").trim() || null;
        const formTitle = (interaction.options.getString("form_title") || "").trim() || null;
        const categoryId = `ticket_${crypto.randomBytes(3).toString("hex")}`;

        await pool.query(
          `INSERT INTO ticket_categories
            (guild_id, category_id, name, support_role_id, parent_id, welcome_message, welcome_type, ping_message, ping_type, questions, description, emoji, form_title)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13)`,
          [
            guild.id, categoryId, name, supportRole.id, parent.id, welcomeMessage,
            welcomeType ? "embed" : "text", pingMessage, pingType ? "embed" : "text",
            JSON.stringify(questions), description, emoji, formTitle,
          ]
        );
        await tickets.refreshPanel(client, guild.id).catch(() => {});
        const qNote = rawQuestions && tickets.parseQuestions(rawQuestions).length < rawQuestions.split(/[,\n]/).filter(q => q.trim()).length
          ? "\nonly the first 5 questions are used."
          : "";
        return sendEmbed(
          `${E.success} category added`,
          `**${name}** (\`${categoryId}\`)\nquestions: **${questions.length}**${qNote}`
        );
      }

      if (sub === "edit") {
        const categoryId = interaction.options.getString("category_id");
        const existing = await getCategory(categoryId);
        if (!existing) return sendEmbed(`${E.error} not found`, `${E.angry} no category with id \`${categoryId}\`.`, 0xff0000);

        const sets = [];
        const vals = [guild.id, categoryId];
        const add = (column, value, cast = "") => {
          vals.push(value);
          sets.push(`${column} = $${vals.length}${cast}`);
        };
        const name = interaction.options.getString("name");
        if (name !== null) {
          if (!name.trim()) return sendEmbed(`${E.error} bad name`, `${E.angry} category name cannot be empty.`, 0xff0000);
          add("name", name.trim());
        }
        const parent = interaction.options.getChannel("parent");
        if (parent) {
          if (parent.type !== ChannelType.GuildCategory) {
            return sendEmbed(`${E.error} bad parent`, `${E.angry} pick a server category for the ticket channels.`, 0xff0000);
          }
          add("parent_id", parent.id);
        }
        const supportRole = interaction.options.getRole("support_role");
        if (supportRole) {
          if (supportRole.id === guild.roles.everyone.id) {
            return sendEmbed(`${E.error} bad role`, `${E.angry} pick a real support role, not @everyone.`, 0xff0000);
          }
          add("support_role_id", supportRole.id);
        }
        const welcomeMessage = interaction.options.getString("welcome_message");
        if (welcomeMessage !== null) add("welcome_message", welcomeMessage.trim() || null);
        const welcomeType = interaction.options.getBoolean("welcome_type");
        if (welcomeType !== null) add("welcome_type", welcomeType ? "embed" : "text");
        const pingMessage = interaction.options.getString("ping_message");
        if (pingMessage !== null) add("ping_message", pingMessage.trim() || null);
        const pingType = interaction.options.getBoolean("ping_type");
        if (pingType !== null) add("ping_type", pingType ? "embed" : "text");
        const questions = interaction.options.getString("questions");
        if (questions !== null) add("questions", JSON.stringify(tickets.parseQuestions(questions)), "::jsonb");
        const description = interaction.options.getString("description");
        if (description !== null) add("description", description.trim() || null);
        const emoji = interaction.options.getString("emoji");
        if (emoji !== null) add("emoji", emoji.trim() || null);
        const formTitle = interaction.options.getString("form_title");
        if (formTitle !== null) add("form_title", formTitle.trim() || null);

        if (!sets.length) return sendEmbed(`${E.error} nothing to change`, `${E.angry} give me at least one option to update.`, 0xff0000);
        await pool.query(
          `UPDATE ticket_categories SET ${sets.join(", ")} WHERE guild_id = $1 AND category_id = $2`,
          vals
        );
        await tickets.refreshPanel(client, guild.id).catch(() => {});
        return sendEmbed(`${E.success} category updated`, `updated **${name || existing.name}** (\`${categoryId}\`).`);
      }

      if (sub === "remove") {
        const categoryId = interaction.options.getString("category_id");
        const res = await pool.query(
          `DELETE FROM ticket_categories WHERE guild_id = $1 AND category_id = $2 RETURNING name`,
          [guild.id, categoryId]
        );
        if (!res.rows.length) return sendEmbed(`${E.error} not found`, `${E.angry} no category with id \`${categoryId}\`.`, 0xff0000);
        await tickets.refreshPanel(client, guild.id).catch(() => {});
        return sendEmbed(`${E.success} category removed`, `removed **${res.rows[0].name}** (\`${categoryId}\`).`);
      }

      if (sub === "list") {
        const categories = await tickets.getCategories(pool, guild.id);
        if (!categories.length) return sendEmbed(`${E.error} no categories`, `${E.angry} add one with \`/ticket category add\`.`, 0xff0000);
        const lines = categories.map(c => {
          const questions = c.questions.length
            ? c.questions.map((q, i) => `${i + 1}. ${q}`).join(" | ")
            : "none";
          return `**${c.emoji ? `${c.emoji} ` : ""}${c.name}** (\`${c.category_id}\`)\n`
            + `${c.description ? `${c.description}\n` : ""}`
            + `role: ${c.support_role_id ? `<@&${c.support_role_id}>` : "none"} | parent: ${c.parent_id ? `<#${c.parent_id}>` : "none"} | welcome: ${c.welcome_type ? "embed" : "text"} | ping: ${c.ping_type ? "embed" : "text"}\n`
            + `form title: ${c.form_title || "default"} | questions: ${questions}`;
        });
        return sendEmbed(`${E.ticket} ticket categories`, lines.join("\n\n").slice(0, 4000), COLOR, false);
      }
    }

    // ── CLOSE ─────────────────────────────────────────────
    if (sub === "close") {
      const ticket = await getTicket();
      if (!ticket) return sendEmbed(`${E.error} not a ticket`, `${E.angry} this is not an open ticket.`, 0xff0000);
      const category = await getCategory(ticket.category_id);
      const settings = await getSettings();
      const allowed = tickets.isStaff(member, category, guild, member?.permissions)
        || String(ticket.user_id) === String(interaction.user.id);
      if (!allowed) return sendEmbed(`${E.error} not allowed`, `${E.angry} only the ticket opener or staff can close this ticket.`, 0xff0000);
      await interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xff0000).setDescription("closing this ticket...")] }).catch(() => {});
      return await tickets.closeTicket(client, guild, interaction.channel, ticket, settings, {
        closedBy: member,
        reason: "closed with /ticket close",
      });
    }

    // ── CLAIM / UNCLAIM ───────────────────────────────────
    if (sub === "claim" || sub === "unclaim") {
      const ticket = await getTicket();
      if (!ticket) return sendEmbed(`${E.error} not a ticket`, `${E.angry} no open ticket here.`, 0xff0000);
      const category = await getCategory(ticket.category_id);
      if (!tickets.isStaff(member, category, guild, member?.permissions)) {
        return sendEmbed(`${E.error} staff only`, `${E.angry} only staff can ${sub} tickets.`, 0xff0000);
      }
      if (sub === "claim") {
        await pool.query(`UPDATE ticket_channels SET claimed_by = $1 WHERE channel_id = $2`, [member.id, interaction.channelId]);
        await interaction.channel.send({ embeds: [new EmbedBuilder().setColor(COLOR).setDescription(`✅ ticket claimed by ${member}.`)] }).catch(() => {});
        return sendEmbed(`${E.success} claimed`, `${E.agree} ticket claimed by ${member}.`);
      }
      await pool.query(`UPDATE ticket_channels SET claimed_by = NULL WHERE channel_id = $1`, [interaction.channelId]);
      await interaction.channel.send({ embeds: [new EmbedBuilder().setColor(COLOR).setDescription(`↩️ ticket unclaimed by ${member}.`)] }).catch(() => {});
      return sendEmbed(`${E.success} unclaimed`, `${E.agree} ticket is unclaimed.`);
    }

    // ── PRIORITY ──────────────────────────────────────────
    if (sub === "priority") {
      const ticket = await getTicket();
      if (!ticket) return sendEmbed(`${E.error} not a ticket`, `${E.angry} no open ticket here.`, 0xff0000);
      const category = await getCategory(ticket.category_id);
      if (!tickets.isStaff(member, category, guild, member?.permissions)) {
        return sendEmbed(`${E.error} staff only`, `${E.angry} only staff can change priority.`, 0xff0000);
      }
      const level = interaction.options.getString("level");
      await pool.query(`UPDATE ticket_channels SET priority = $1 WHERE channel_id = $2`, [level, interaction.channelId]);
      const rest = String(interaction.channel.name || "").split("-").slice(1).join("-") || "ticket";
      await interaction.channel.setName(`${level}-${rest}`.slice(0, 100)).catch(() => {});
      return sendEmbed(`${E.success} priority updated`, `ticket priority is now ${tickets.PRIORITIES[level] || level}.`);
    }

    // ── ADD / REMOVE USER ─────────────────────────────────
    if (sub === "add" || sub === "remove") {
      const ticket = await getTicket();
      if (!ticket) return sendEmbed(`${E.error} not a ticket`, `${E.angry} no open ticket here.`, 0xff0000);
      const category = await getCategory(ticket.category_id);
      const allowed = String(ticket.user_id) === String(interaction.user.id)
        || tickets.isStaff(member, category, guild, member?.permissions);
      if (!allowed) return sendEmbed(`${E.error} not allowed`, `${E.angry} only the ticket opener or staff can change who is in the ticket.`, 0xff0000);
      const target = interaction.options.getUser("user");
      const allow = sub === "add";
      const perms = allow
        ? {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
        }
        : {
          ViewChannel: false,
          SendMessages: false,
        };
      await interaction.channel.permissionOverwrites.edit(target.id, perms).catch(() => {});
      return sendEmbed(
        `${allow ? E.success : E.error} user ${allow ? "added" : "removed"}`,
        `${allow ? E.agree : E.angry} ${target} has been ${allow ? "added to" : "removed from"} the ticket.`
      );
    }

    // ── TAG ───────────────────────────────────────────────
    if (sub === "tag") {
      const tag = interaction.options.getString("tag").toLowerCase().trim();
      if (!tag) return sendEmbed(`${E.error} bad tag`, `${E.angry} tag cannot be empty.`, 0xff0000);
      const ticket = await getTicket();
      if (!ticket) return sendEmbed(`${E.error} not a ticket`, `${E.angry} no open ticket here.`, 0xff0000);
      const category = await getCategory(ticket.category_id);
      if (!tickets.isStaff(member, category, guild, member?.permissions)) {
        return sendEmbed(`${E.error} staff only`, `${E.angry} only staff can tag tickets.`, 0xff0000);
      }
      const tags = Array.isArray(ticket.tags) ? [...ticket.tags] : [];
      if (!tags.includes(tag)) {
        tags.push(tag);
        await pool.query(`UPDATE ticket_channels SET tags = $1 WHERE channel_id = $2`, [tags, interaction.channelId]);
      }
      return sendEmbed(`${E.success} tag added`, `${E.agree} tag **${tag}** added.`);
    }

    // ── STATS ─────────────────────────────────────────────
    if (sub === "stats") {
      if (!isAdmin) return sendEmbed(`${E.error} admin only`, `${E.angry} you need administrator permission.`, 0xff0000);
      const res = await pool.query(`
        SELECT category_id, COUNT(*) AS total,
          SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open,
          SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed,
          AVG(rating) AS avg_rating
        FROM ticket_channels
        WHERE guild_id = $1
        GROUP BY category_id`, [guild.id]);
      if (!res.rows.length) return sendEmbed(`${E.error} no data`, `${E.angry} no tickets yet.`, 0xff0000);
      const categories = await tickets.getCategories(pool, guild.id);
      const nameOf = (id) => categories.find(c => String(c.category_id) === String(id))?.name || id;
      const lines = res.rows.map(r =>
        `**${nameOf(r.category_id)}**: total ${r.total}, open ${r.open}, closed ${r.closed}, avg rating ${r.avg_rating ? Number(r.avg_rating).toFixed(1) : "n/a"}`
      );
      return sendEmbed(`${E.ticket} ticket stats`, lines.join("\n").slice(0, 4000), COLOR, false);
    }

    // ── DELETE (admin) ────────────────────────────────────
    if (sub === "delete") {
      if (!isAdmin) return sendEmbed(`${E.error} admin only`, `${E.angry} you need administrator permission.`, 0xff0000);
      const channel = interaction.options.getChannel("channel");
      const existing = await pool.query(
        `SELECT channel_id FROM ticket_channels WHERE channel_id = $1 AND guild_id = $2`,
        [channel.id, guild.id]
      );
      if (!existing.rows.length) {
        return sendEmbed(`${E.error} not a ticket`, `${E.angry} that channel is not a saved ticket.`, 0xff0000);
      }
      await pool.query(`DELETE FROM ticket_channels WHERE channel_id = $1 AND guild_id = $2`, [channel.id, guild.id]);
      await channel.delete("admin delete").catch(() => {});
      return sendEmbed(`${E.success} ticket deleted`, `${E.agree} deleted ${channel}.`);
    }

    return sendEmbed(`${E.error} unknown`, "unknown subcommand.", 0xff0000);
  },
};
