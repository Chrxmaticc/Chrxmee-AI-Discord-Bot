const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ChannelType,
  MessageFlags,
} = require("discord.js");
const reports = require("../utils/reports");
const tickets = require("../cogs/tickets");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  agree: "<:agreed:1525639597135237131>",
  settings: "<:Settings:1525601248278216725>",
  file: "<:File_Icon:1526542046213570681>",
  channel: "<:Channel:1531901854361849929>",
  lock: "<:lock:1530377198324945056>",
  unlock: "<:unlock:1530377714995826831>",
  angry: "<:angry_cry:1526029511882440744>",
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName("reports")
    .setDescription("configure the report system (staff)")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand((sub) =>
      sub
        .setName("channel")
        .setDescription("choose the channel where reports are sent")
        .addChannelOption((o) =>
          o
            .setName("channel")
            .setDescription("report log channel")
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("toggle")
        .setDescription("turn reports on or off")
        .addBooleanOption((o) =>
          o.setName("enabled").setDescription("enable or disable reports").setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("tickets")
        .setDescription("let reporters open a ticket from their report")
        .addBooleanOption((o) =>
          o.setName("enabled").setDescription("allow opening a ticket from a report").setRequired(false)
        )
        .addStringOption((o) =>
          o
            .setName("category_id")
            .setDescription("ticket category id for report tickets (see /ticket category list)")
            .setRequired(false)
            .setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("ping")
        .setDescription("set or clear the ping role for a report type")
        .addStringOption((o) =>
          o.setName("type").setDescription("report type name").setRequired(true).setMaxLength(40).setAutocomplete(true)
        )
        .addRoleOption((o) =>
          o.setName("role").setDescription("role to ping (leave empty to clear)").setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("type-add")
        .setDescription("add or update a report type")
        .addStringOption((o) =>
          o.setName("name").setDescription("type name").setRequired(true).setMaxLength(40)
        )
        .addRoleOption((o) =>
          o.setName("ping_role").setDescription("role to ping for this type").setRequired(false)
        )
        .addStringOption((o) =>
          o.setName("description").setDescription("short description").setRequired(false).setMaxLength(100)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("type-remove")
        .setDescription("remove a report type")
        .addStringOption((o) =>
          o.setName("name").setDescription("type name").setRequired(true).setMaxLength(40).setAutocomplete(true)
        )
    )
    .addSubcommand((sub) => sub.setName("types").setDescription("list report types and their ping roles"))
    .addSubcommand((sub) => sub.setName("settings").setDescription("show the current report setup")),

  async autocomplete(interaction, client) {
    try {
      if (!interaction.guildId) return interaction.respond([]);
      const focused = interaction.options.getFocused(true);
      const query = String(focused.value || "").toLowerCase();
      if (["type", "name"].includes(focused.name)) {
        const types = await reports.getTypes(client.pool, interaction.guildId);
        const list = types
          .filter((t) => t.name.startsWith(query) || t.name.includes(query) || String(t.description || "").toLowerCase().includes(query))
          .slice(0, 25)
          .map((t) => ({ name: `${t.name}${t.ping_role_id ? " · ping set" : ""}`.slice(0, 100), value: t.name }));
        return interaction.respond(list);
      }
      if (focused.name === "category_id") {
        const cats = await tickets.getCategories(client.pool, interaction.guildId);
        const list = cats
          .filter((c) => `${c.name} ${c.category_id}`.toLowerCase().includes(query))
          .slice(0, 25)
          .map((c) => ({ name: `${c.name} (${c.category_id})`.slice(0, 100), value: String(c.category_id) }));
        return interaction.respond(list);
      }
      return interaction.respond([]);
    } catch {
      try { await interaction.respond([]); } catch {}
    }
  },

  async execute(interaction, client) {
    const pool = client.pool;
    const guild = interaction.guild;

    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); }
    catch { try { await interaction.deferReply(); } catch {} }

    const send = async (embed) =>
      interaction.editReply({ embeds: [embed] })
        .catch(() => interaction.followUp({ embeds: [embed], ephemeral: true }).catch(() => {}));
    const ok = (msg) => send(new EmbedBuilder().setColor(reports.COLOR_OK).setDescription(`${E.success} ${msg}`));
    const fail = (msg) => send(new EmbedBuilder().setColor(reports.COLOR_ERR).setDescription(`${E.error} ${msg}`));
    const info = (title, desc) => send(new EmbedBuilder().setColor(reports.COLOR).setTitle(title).setDescription(desc));

    if (!guild) return fail("this command only works in servers.");

    const perms = interaction.memberPermissions || interaction.member?.permissions;
    const canManage = perms?.has?.(PermissionFlagsBits.ManageGuild) ||
      perms?.has?.(PermissionFlagsBits.Administrator) ||
      (guild.ownerId && interaction.user.id === guild.ownerId);
    if (!canManage) return fail("staff only. you need **Manage Server** permission.");

    try {
      const sub = interaction.options.getSubcommand();
      const types = await reports.ensureTypes(pool, guild.id);

      if (sub === "channel") {
        const channel = interaction.options.getChannel("channel");
        if (!channel || (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement)) {
          return fail("pick a normal text channel for reports.");
        }
        await reports.setChannel(pool, guild.id, channel.id);
        return ok(
          `reports will be sent to <#${channel.id}>.\n` +
          `types: ${types.map((t) => `\`${t.name}\``).join(", ") || "none"}\n` +
          "-# set a ping role for a type with `/reports ping type:user role:@Staff`."
        );
      }

      if (sub === "toggle") {
        const enabled = interaction.options.getBoolean("enabled");
        await reports.setEnabled(pool, guild.id, enabled);
        return ok(`reports are now **${enabled ? "enabled" : "disabled"}**.`);
      }

      if (sub === "tickets") {
        const enabledOpt = interaction.options.getBoolean("enabled");
        const categoryOpt = interaction.options.getString("category_id");
        let changed = false;

        if (enabledOpt !== null) {
          await reports.setTicketEnabled(pool, guild.id, enabledOpt);
          changed = true;
        }
        if (categoryOpt !== null) {
          const raw = String(categoryOpt || "").trim();
          if (!raw || ["none", "off", "clear", "reset", "default"].includes(raw.toLowerCase())) {
            await reports.setTicketCategory(pool, guild.id, null);
          } else {
            const category = await tickets.getCategory(pool, guild.id, raw);
            if (!category) return fail(`no ticket category with id \`${raw}\`. check \`/ticket category list\`.`);
            await reports.setTicketCategory(pool, guild.id, category.category_id);
          }
          changed = true;
        }

        const settings = await reports.getSettings(pool, guild.id);
        const category = settings?.ticket_category_id
          ? await tickets.getCategory(pool, guild.id, settings.ticket_category_id)
          : null;
        const ticketSettings = await tickets.getSettings(pool, guild.id).catch(() => null);
        const status = `report tickets: **${settings?.ticket_enabled ? "on" : "off"}**\n` +
          `category: ${category ? `**${category.name}** (\`${category.category_id}\`)` : "first ticket category (default)"}\n` +
          `ticket system: **${ticketSettings?.enabled ? "enabled" : "not set up"}**\n` +
          "-# use `/ticket setup` and `/ticket category add` to set up tickets.";
        if (!changed) return info(`${E.settings} report tickets`, status);
        return ok(status);
      }

      if (sub === "ping") {
        const typeName = reports.normalizeTypeName(interaction.options.getString("type"));
        if (!typeName) return fail("type name cannot be empty.");
        const role = interaction.options.getRole("role");
        const res = await reports.setTypePing(pool, guild.id, typeName, role ? role.id : null);
        if (role) {
          return ok(`${res.created ? "added report type" : "updated"} **${typeName}** — pings <@&${role.id}>.`);
        }
        return ok(`${res.created ? "added report type" : "updated"} **${typeName}** — ping role cleared.`);
      }

      if (sub === "type-add") {
        const name = reports.normalizeTypeName(interaction.options.getString("name"));
        if (!name) return fail("type name needs letters or numbers.");
        const role = interaction.options.getRole("ping_role");
        const description = interaction.options.getString("description");
        const res = await reports.addType(pool, guild.id, name, {
          pingRoleId: role ? role.id : undefined,
          description: description !== null ? description.trim().slice(0, 100) : undefined,
        });
        const t = res.type;
        return ok(
          `${res.created ? "added" : "updated"} report type **${t.name}**` +
          `\nping role: ${t.ping_role_id ? `<@&${t.ping_role_id}>` : "none"}` +
          `${t.description ? `\ndescription: ${t.description}` : ""}`
        );
      }

      if (sub === "type-remove") {
        const name = reports.normalizeTypeName(interaction.options.getString("name"));
        const removed = await reports.removeType(pool, guild.id, name);
        if (!removed) return fail(`no report type \`${name}\` in this server.`);
        return ok(`removed report type **${removed.name}**. reports with that type stay in the report channel.`);
      }

      if (sub === "types") {
        const list = await reports.getTypes(pool, guild.id);
        if (!list.length) {
          return info(`${E.file} report types`, "no report types yet. add one with `/reports type-add`.");
        }
        const lines = list.map((t) =>
          `• **${t.name}** — ping: ${t.ping_role_id ? `<@&${t.ping_role_id}>` : "none"}${t.description ? ` — ${t.description}` : ""}`
        );
        return info(`${E.file} report types (${list.length})`, lines.join("\n").slice(0, 4000));
      }

      if (sub === "settings") {
        const settings = await reports.getSettings(pool, guild.id);
        const list = await reports.getTypes(pool, guild.id);
        const category = settings?.ticket_category_id
          ? await tickets.getCategory(pool, guild.id, settings.ticket_category_id)
          : null;
        const lines = [
          `status: **${!settings?.channel_id ? "not set up" : settings.enabled ? "enabled" : "disabled"}**`,
          `channel: ${settings?.channel_id ? `<#${settings.channel_id}>` : "*not set*"}`,
          `reporter tickets: **${settings?.ticket_enabled ? "on" : "off"}**${category ? ` — category **${category.name}**` : " — default category"}`,
          `types: ${list.length ? list.map((t) => `\`${t.name}\`${t.ping_role_id ? ` → <@&${t.ping_role_id}>` : ""}`).join(", ") : "none"}`,
          "",
          "-# setup: `/reports channel #channel` · `/reports ping type:user role:@Staff` · `/reports tickets enabled:true`",
        ];
        return info(`${E.settings} report setup`, lines.join("\n").slice(0, 4000));
      }

      return fail("unknown subcommand.");
    } catch (err) {
      console.error("[reports] error:", err.message);
      return fail("something went wrong with the reports command.");
    }
  },
};
