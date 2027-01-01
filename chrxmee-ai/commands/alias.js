const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require("discord.js");
const aliases = require("../utils/aliases");
const { BUILTIN_NAMES } = require("../utils/prefixCommand");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  agree: "<:agreed:1525639597135237131>",
  settings: "<:Settings:1525601248278216725>",
  rename: "<:Pencil:1530377899251601408>",
};

const OK = 0x57f287;
const ERR = 0xff3b3b;
const COLOR = 0x5b7fd4;
const MAX_ALIASES = 100;
const RESERVED_ALIASES = ["duel", "gamble", "bomb", "juul", "coinflip", "dice", "8ball"];

async function getPrefix(pool, guildId) {
  try {
    const res = await pool.query(`SELECT prefix FROM guild_settings WHERE guild_id = $1`, [String(guildId)]);
    return res.rows[0]?.prefix || "!";
  } catch {
    return "!";
  }
}

function cleanCommandName(raw) {
  return String(raw || "").trim().toLowerCase().replace(/^[!/.,;:]+/, "").replace(/^\//, "").slice(0, 60);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("alias")
    .setDescription("make short prefix aliases for commands")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("make a short name run another command")
        .addStringOption((o) =>
          o.setName("command").setDescription("command to alias (e.g. ask)").setRequired(true).setAutocomplete(true)
        )
        .addStringOption((o) =>
          o.setName("alias").setDescription("new short name (e.g. a)").setRequired(true).setMaxLength(32)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("remove a prefix alias")
        .addStringOption((o) =>
          o.setName("alias").setDescription("alias to remove").setRequired(true).setAutocomplete(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("list")
        .setDescription("show the aliases in this server")
        .addStringOption((o) =>
          o.setName("command").setDescription("only show aliases for this command").setRequired(false).setAutocomplete(true)
        )
    ),

  async autocomplete(interaction, client) {
    try {
      const focused = interaction.options.getFocused(true);
      const query = String(focused.value || "").toLowerCase();
      if (focused.name === "command") {
        const names = new Set();
        for (const name of client.commands.keys()) names.add(String(name).toLowerCase());
        for (const name of BUILTIN_NAMES) names.add(name);
        const list = [...names]
          .filter((n) => n.startsWith(query) || n.includes(query))
          .sort()
          .slice(0, 25)
          .map((n) => ({ name: n, value: n }));
        return interaction.respond(list);
      }
      if (focused.name === "alias") {
        const rows = await aliases.listAliases(client.pool, interaction.guildId);
        const list = rows
          .filter((r) => r.alias.startsWith(query) || r.alias.includes(query) || r.command_name.includes(query))
          .slice(0, 25)
          .map((r) => ({ name: `${r.alias} → ${r.command_name}`.slice(0, 100), value: r.alias }));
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

    try { await interaction.deferReply({ flags: 64 }); }
    catch { try { await interaction.deferReply(); } catch {} }

    const send = async (description, color = COLOR, title = null) => {
      const embed = new EmbedBuilder().setColor(color).setDescription(description);
      if (title) embed.setTitle(title);
      return interaction.editReply({ embeds: [embed] })
        .catch(() => interaction.followUp({ embeds: [embed], ephemeral: true }).catch(() => {}));
    };

    const fail = (msg) => send(`${E.error} ${msg}`, ERR);

    if (!guild) return fail("this command only works in servers.");

    const perms = interaction.memberPermissions || interaction.member?.permissions;
    const canManage = perms?.has?.(PermissionFlagsBits.ManageGuild) ||
      perms?.has?.(PermissionFlagsBits.Administrator) ||
      (guild.ownerId && interaction.user.id === guild.ownerId);
    if (!canManage) return fail("staff only. you need **Manage Server** permission.");

    try {
      await aliases.ensureTables(pool);
      const sub = interaction.options.getSubcommand();
      const prefix = await getPrefix(pool, guild.id);

      if (sub === "add") {
        const cmdName = cleanCommandName(interaction.options.getString("command"));
        const alias = aliases.normalizeAlias(interaction.options.getString("alias"));

        if (!aliases.isValidAlias(alias)) {
          return fail("alias must be 1–32 characters. use letters, numbers, `-` or `_`.");
        }

        const commandExists = client.commands.has(cmdName) || BUILTIN_NAMES.includes(cmdName);
        if (!commandExists) {
          return fail(`unknown command \`${cmdName || "?"}\`. pick a real command like \`ask\`.`);
        }
        if (client.commands.has(alias) || BUILTIN_NAMES.includes(alias) || RESERVED_ALIASES.includes(alias)) {
          return fail(`\`${alias}\` is already a command name. pick another alias.`);
        }

        const existing = await aliases.getAliasRow(pool, guild.id, alias);
        if (existing) {
          if (existing.command_name === cmdName) {
            return fail(`alias \`${prefix}${alias}\` already points to \`${cmdName}\`.`);
          }
          return fail(`alias \`${prefix}${alias}\` already points to \`${existing.command_name}\`. remove it first with \`/alias remove\`.`);
        }

        const total = await aliases.countAliases(pool, guild.id);
        if (total >= MAX_ALIASES) {
          return fail(`this server already has ${MAX_ALIASES} aliases. remove one first.`);
        }

        await aliases.setAlias(pool, guild.id, alias, cmdName, interaction.user.id);
        return send(
          `${E.success} alias added: \`${prefix}${alias}\` → \`${cmdName}\`\nexample: \`${prefix}${alias} hello!\` runs the same as \`${prefix}${cmdName} hello!\``,
          OK
        );
      }

      if (sub === "remove") {
        const alias = aliases.normalizeAlias(interaction.options.getString("alias"));
        if (!aliases.isValidAlias(alias)) return fail("that is not a valid alias.");
        const removed = await aliases.removeAlias(pool, guild.id, alias);
        if (!removed) return fail(`no alias \`${prefix}${alias}\` in this server.`);
        return send(`${E.success} removed alias \`${prefix}${removed.alias}\` (was \`${removed.command_name}\`).`, OK);
      }

      if (sub === "list") {
        const filter = interaction.options.getString("command");
        const cleanFilter = filter ? cleanCommandName(filter) : null;
        const rows = await aliases.listAliases(pool, guild.id, cleanFilter);
        if (!rows.length) {
          return send(
            `${E.settings} no aliases yet.${cleanFilter ? ` add one for \`${cleanFilter}\` with \`/alias add\`.` : " add one with `/alias add command:ask alias:a`."}`
          );
        }
        const lines = rows.slice(0, 50).map((r) => `\`${prefix}${r.alias}\` → \`${r.command_name}\``);
        const desc = `${E.rename} prefix aliases\n${lines.join("\n")}${rows.length > 50 ? `\n…and ${rows.length - 50} more` : ""}`;
        return send(desc.slice(0, 4000), COLOR);
      }

      return fail("unknown subcommand.");
    } catch (err) {
      console.error("[alias] error:", err.message);
      return fail("something went wrong with the alias command.");
    }
  },
};
