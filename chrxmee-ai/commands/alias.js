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

function lookupCommand(client, name) {
  const key = String(name || "").toLowerCase();
  const map = client?.commands || client?.prefixCommands;
  return map?.get?.(key) || null;
}

// every runnable name: top-level commands, subcommands and group subcommands
function commandPaths(client) {
  const names = new Set();
  const list = client?.commands ? [...client.commands.values()] : [];
  for (const command of list) {
    const name = String(command?.data?.name || "").toLowerCase();
    if (!name) continue;
    names.add(name);
    let meta;
    try { meta = command.data.toJSON(); } catch { meta = null; }
    for (const opt of meta?.options || []) {
      if (opt.type === 1) {
        names.add(`${name} ${opt.name}`);
      } else if (opt.type === 2) {
        for (const sb of opt.options || []) {
          if (sb.type === 1) names.add(`${name} ${opt.name} ${sb.name}`);
        }
      }
    }
  }
  for (const name of BUILTIN_NAMES) names.add(name);
  return [...names].sort();
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("alias")
    .setDescription("make short prefix aliases for commands, subcommands and multi-word names")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("make a short name run another command")
        .addStringOption((o) =>
          o
            .setName("command")
            .setDescription("command or subcommand to alias (e.g. snipe clear)")
            .setRequired(true)
            .setAutocomplete(true)
        )
        .addStringOption((o) =>
          o
            .setName("alias")
            .setDescription("new short name, spaces allowed (e.g. cs)")
            .setRequired(true)
            .setMaxLength(aliases.MAX_ALIAS_LENGTH)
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
          o
            .setName("command")
            .setDescription("only show aliases for this command")
            .setRequired(false)
            .setAutocomplete(true)
        )
    ),

  async autocomplete(interaction, client) {
    try {
      const focused = interaction.options.getFocused(true);
      const query = String(focused.value || "").toLowerCase();
      if (focused.name === "command") {
        const list = commandPaths(client)
          .filter((n) => !query || n.startsWith(query) || n.includes(query))
          .slice(0, 25)
          .map((n) => ({ name: n.slice(0, 100), value: n }));
        return interaction.respond(list);
      }
      if (focused.name === "alias") {
        const rows = await aliases.listAliases(client.pool, interaction.guildId);
        const list = rows
          .filter((r) => !query || r.alias.includes(query) || r.command_name.includes(query))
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

    const send = async (title, description, color = COLOR) => {
      const embed = new EmbedBuilder()
        .setColor(color)
        .setTitle(title)
        .setDescription(description)
        .setFooter({ text: "/alias · hides nothing, just makes commands shorter" });
      return interaction.editReply({ embeds: [embed] })
        .catch(() => interaction.followUp({ embeds: [embed], ephemeral: true }).catch(() => {}));
    };

    const fail = (msg) => send(`${E.error} alias failed`, msg, ERR);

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
        const cmdInput = aliases.normalizeTarget(interaction.options.getString("command"));
        const alias = aliases.normalizeAlias(interaction.options.getString("alias"));

        if (!aliases.isValidAlias(alias)) {
          return fail("alias must be 1–40 characters. use letters, numbers, spaces, `-` or `_`, with no double spaces.");
        }

        let target = null;
        if (BUILTIN_NAMES.includes(cmdInput)) {
          target = { commandName: cmdInput, group: null, sub: null, chain: cmdInput };
        } else {
          target = aliases.parseAliasTarget(cmdInput, (name) => lookupCommand(client, name));
        }
        if (!target) {
          return fail(`unknown command or subcommand \`${cmdInput || "?"}\`. pick a real one like \`snipe clear\` or \`ai ask\`.`);
        }

        const firstWord = alias.split(" ")[0];
        if (lookupCommand(client, firstWord) || BUILTIN_NAMES.includes(firstWord) || RESERVED_ALIASES.includes(firstWord)) {
          return fail(`\`${alias}\` starts with a real command name. real commands always win, so pick another alias.`);
        }

        const existing = await aliases.getAliasRow(pool, guild.id, alias);
        if (existing) {
          if (existing.command_name === target.chain) {
            return fail(`alias \`${prefix}${alias}\` already points to \`${target.chain}\`.`);
          }
          return fail(`alias \`${prefix}${alias}\` already points to \`${existing.command_name}\`. remove it first with \`/alias remove\`.`);
        }

        const total = await aliases.countAliases(pool, guild.id);
        if (total >= MAX_ALIASES) {
          return fail(`this server already has ${MAX_ALIASES} aliases. remove one first.`);
        }

        await aliases.setAlias(pool, guild.id, alias, target.chain, interaction.user.id);
        return send(
          `${E.success} alias saved`,
          `> \`${prefix}${alias}\` → \`${target.chain}\`\n` +
            `-# \`${prefix}${alias}\` runs \`${prefix}${target.chain}\`. add text after it and it goes to the command.\n` +
            `-# tip: use quotes for a multi-word alias, like \`${prefix}alias add snipe clear "clear all"\`.`,
          OK
        );
      }

      if (sub === "remove") {
        const alias = aliases.normalizeAlias(interaction.options.getString("alias"));
        if (!aliases.isValidAlias(alias)) return fail("that is not a valid alias.");
        const removed = await aliases.removeAlias(pool, guild.id, alias);
        if (!removed) return fail(`no alias \`${prefix}${alias}\` in this server.`);
        return send(
          `${E.success} alias removed`,
          `> \`${prefix}${removed.alias}\` is gone. it used to run \`${removed.command_name}\`.`,
          OK
        );
      }

      if (sub === "list") {
        const filter = interaction.options.getString("command");
        const cleanFilter = filter ? aliases.normalizeTarget(filter) : null;
        const rows = await aliases.listAliases(pool, guild.id);
        const filtered = cleanFilter
          ? rows.filter((r) => r.command_name === cleanFilter || r.command_name.startsWith(`${cleanFilter} `))
          : rows;
        if (!filtered.length) {
          return send(
            `${E.settings} aliases`,
            cleanFilter
              ? `no aliases for \`${cleanFilter}\` yet. add one with \`/alias add\`.`
              : `no aliases yet. add one with \`/alias add command:snipe clear alias:cs\`.`
          );
        }
        const lines = filtered.slice(0, 50).map((r) => `> \`${prefix}${r.alias}\` → \`${r.command_name}\``);
        const desc = `${lines.join("\n")}${filtered.length > 50 ? `\n-# …and ${filtered.length - 50} more` : ""}`;
        return send(
          `${E.rename} aliases${cleanFilter ? ` for ${cleanFilter}` : ""}`,
          desc.slice(0, 4000),
          COLOR
        );
      }

      return fail("unknown subcommand.");
    } catch (err) {
      console.error("[alias] error:", err.message);
      return fail("something went wrong with the alias command.");
    }
  },
};
