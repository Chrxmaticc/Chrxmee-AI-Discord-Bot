const fs = require("fs");
const path = require("path");
const { BUILTIN_NAMES, runPrefixCommand } = require("../utils/prefixCommand");
const aliases = require("../utils/aliases");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  agree: "<:agreed:1525639597135237131>",
};
const APPEAL_LINK = "https://discord.gg/rTrJyPyayg";

const GAME_GROUP_ALIASES = { duel: "duel", gamble: "gamble", bomb: "bomb", juul: "juul" };
const GAME_DIRECT_ALIASES = { coinflip: "coinflip", dice: "dice", "8ball": "8ball" };

function loadPrefixCommands(client) {
  if (client.prefixCommands) return client.prefixCommands;
  const commandsPath = path.join(__dirname, "..", "commands");
  const commandFiles = fs.readdirSync(commandsPath).filter((file) => file.endsWith(".js"));
  const commands = new Map();
  for (const file of commandFiles) {
    try {
      const command = require(path.join(commandsPath, file));
      if ("data" in command && "execute" in command) {
        commands.set(command.data.name.toLowerCase(), command);
      }
    } catch {}
  }
  client.prefixCommands = commands;
  return commands;
}

async function runBuiltin(commandName, message, client, pool) {
  if (commandName === "ping") return message.reply(`-# ${E.agree} pong · \`${Math.round(client.ws?.ping || 0)}ms\``);
  if (commandName === "id") {
    return message.reply(`${E.ai} client id: ${client.user.id}\ntag: ${client.user.tag}`);
  }
  if (commandName === "deploy") {
    const allowedOwners = [process.env.OWNER_ID, process.env.OWNER_ID2].filter(Boolean);
    if (!allowedOwners.includes(message.author.id)) {
      return message.reply(`${E.error} owner only.`);
    }

    const { REST, Routes } = require("discord.js");
    const fs = require("fs");
    const path = require("path");

    const commands = [];
    const seen = new Set();
    const duplicates = [];
    const commandsPath = path.join(__dirname, "..", "commands");
    const commandFiles = fs.readdirSync(commandsPath).filter((file) => file.endsWith(".js"));

    for (const file of commandFiles) {
      try {
        const command = require(path.join(commandsPath, file));
        if ("data" in command && "execute" in command) {
          const name = command.data.name.toLowerCase();
          if (seen.has(name)) {
            duplicates.push(command.data.name);
            continue;
          }
          seen.add(name);
          commands.push(command.data.toJSON());
        }
      } catch (e) {
        console.error(`skipped ${file}: ${e.message}`);
      }
    }

    const rest = new REST({ version: "10" }).setToken(process.env.BOT_TOKEN);
    try {
      const registered = await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
      return message.reply(
        `${E.success} registered **${registered.length}** slash commands.${
          duplicates.length ? ` (skipped duplicates: ${duplicates.join(", ")})` : ""
        }`
      );
    } catch (err) {
      return message.reply(`${E.error} registration failed: ${err.message}`);
    }
  }
  return null;
}

module.exports = {
  name: "messageCreate",
  async execute(message) {
    if (message.author.bot) return;

    const client = message.client;
    const pool = client.pool;
    const userId = message.author.id;
    const guildId = message.guildId;

    // ─── SELF PREFIX ───
    let selfPrefix = null;
    try {
      const selfPrefRes = await pool.query(
        `SELECT prefix FROM self_prefixes WHERE user_id = $1`,
        [message.author.id]
      );
      if (selfPrefRes.rows[0]?.prefix) {
        selfPrefix = selfPrefRes.rows[0].prefix;
      }
    } catch (err) {
      console.error("self prefix check failed:", err.message);
    }

    // Determine which prefix to use: self prefix if available, else server prefix
    let prefix = selfPrefix || null;

    if (!prefix && message.guild) {
      try {
        const res = await pool.query(
          `SELECT prefix FROM guild_settings WHERE guild_id = $1`,
          [message.guildId]
        );
        if (res.rows[0]?.prefix) prefix = res.rows[0].prefix;
      } catch {}
    }

    if (!prefix) prefix = "!";

    if (!message.content.startsWith(prefix)) return;

    const raw = message.content.slice(prefix.length).trim();
    if (!raw) return;
    const firstSpace = raw.search(/\s/);
    const typedName = (firstSpace === -1 ? raw : raw.slice(0, firstSpace)).toLowerCase();
    const restText = firstSpace === -1 ? "" : raw.slice(firstSpace).trim();
    if (!typedName) return;

    // ─── WHITELIST OVERRIDE & BLACKLIST CHECK ───
    let isUserWhitelisted = false;
    let isServerWhitelisted = false;

    try {
      const userWl = await pool.query(
        `SELECT 1 FROM user_whitelist WHERE user_id = $1`,
        [userId]
      );
      isUserWhitelisted = userWl.rows.length > 0;

      if (guildId) {
        const serverWl = await pool.query(
          `SELECT 1 FROM server_whitelist WHERE guild_id = $1`,
          [guildId]
        );
        isServerWhitelisted = serverWl.rows.length > 0;
      }

      const isFullyWhitelisted = isUserWhitelisted && (guildId ? isServerWhitelisted : true);

      if (!isFullyWhitelisted) {
        if (!isUserWhitelisted) {
          const userBl = await pool.query(
            `SELECT reason FROM user_blacklist WHERE user_id = $1`,
            [userId]
          );
          if (userBl.rows[0]) {
            const reason = userBl.rows[0].reason || "no reason provided";
            return message
              .reply(
                `${E.error} yeah you can’t access this command, WELL FOLLOW THE RULES BUDDY. heres the reason, appeal in ${APPEAL_LINK} if you think this is false. reason: ${reason}`
              )
              .catch(() => {});
          }
        }

        if (guildId && !isServerWhitelisted) {
          const serverBl = await pool.query(
            `SELECT reason FROM server_blacklist WHERE guild_id = $1`,
            [guildId]
          );
          if (serverBl.rows[0]) {
            const reason = serverBl.rows[0].reason || "no reason provided";
            return message
              .reply(`${E.error} this server is blacklisted. reason: ${reason}. appeal at ${APPEAL_LINK}`)
              .catch(() => {});
          }
        }
      }
    } catch (err) {
      console.error("blacklist/whitelist check in prefix failed:", err.message);
    }

    // ─── RESOLVE COMMAND (built-in, alias, game shortcut) ───
    const prefixCommands = loadPrefixCommands(client);
    let command = null;
    let commandName = typedName;
    let builtinName = BUILTIN_NAMES.includes(typedName) ? typedName : null;
    let forcedGroup = null;
    let forcedSub = null;
    let displayName = typedName;
    let parseText = restText;

    if (!builtinName) {
      command = prefixCommands.get(typedName) || null;
      if (!command && (GAME_GROUP_ALIASES[typedName] || GAME_DIRECT_ALIASES[typedName])) {
        command = prefixCommands.get("games") || null;
        if (command) {
          if (GAME_GROUP_ALIASES[typedName]) forcedGroup = GAME_GROUP_ALIASES[typedName];
          else forcedSub = GAME_DIRECT_ALIASES[typedName];
        }
      }
      if (!command && guildId) {
        let rows = [];
        try {
          await aliases.ensureTables(pool);
          rows = await aliases.listAliases(pool, guildId);
        } catch (err) {
          console.error("alias lookup failed:", err.message);
        }
        const rawLower = raw.toLowerCase();
        let match = null;
        for (const row of rows) {
          const name = aliases.normalizeAlias(row.alias);
          if (!name) continue;
          if (rawLower === name || rawLower.startsWith(`${name} `)) {
            if (!match || name.length > match.name.length) match = { name, row };
          }
        }
        if (match) {
          const targetText = aliases.normalizeTarget(match.row.command_name);
          const remainder = raw.slice(match.name.length).trim();
          if (BUILTIN_NAMES.includes(targetText)) {
            builtinName = targetText;
          } else {
            const lookup = (name) => prefixCommands.get(name) || null;
            const targetCommand = lookup(targetText.split(" ")[0]);
            const parsedTarget = targetCommand ? aliases.parseAliasTarget(targetText, lookup) : null;
            if (targetCommand && parsedTarget) {
              command = targetCommand;
              commandName = targetCommand.data.name.toLowerCase();
              forcedGroup = parsedTarget.group || null;
              forcedSub = parsedTarget.sub || null;
              displayName = match.name;
              parseText = remainder;
            }
          }
        }
      }
      if (command) commandName = command.data.name.toLowerCase();
    }

    if (builtinName) {
      try {
        return await runBuiltin(builtinName, message, client, pool);
      } catch (err) {
        console.error(`prefix builtin error for ${builtinName}:`, err.message);
        return message.reply(`${E.error} something went wrong with that prefix command.`).catch(() => {});
      }
    }

    if (!command) return;

    // ─── COMMAND ACCESS CHECK (per-server, with reasons) ───
    if (message.guild) {
      try {
        const defRes = await pool.query(
          `SELECT cmd_default_mode FROM guild_settings WHERE guild_id = $1`,
          [message.guildId]
        );
        const defaultMode = defRes.rows[0]?.cmd_default_mode || "allow_all";

        const rules = await pool.query(
          `SELECT target_type, target_id, access, reason FROM cmd_access
           WHERE guild_id = $1 AND (command_name = $2 OR command_name = 'all')`,
          [message.guildId, commandName]
        );

        let allowed = defaultMode === "allow_all";
        let denialReason = null;

        for (const rule of rules.rows) {
          const isMatch =
            rule.target_type === "user"
              ? rule.target_id === message.author.id
              : message.member?.roles.cache.has(rule.target_id);
          if (!isMatch) continue;

          if (rule.access === "deny") {
            allowed = false;
            denialReason = rule.reason || null;
            break;
          } else if (rule.access === "allow") {
            allowed = true;
            denialReason = null;
          }
        }

        if (!allowed) {
          const errorMsg = denialReason
            ? `${E.error} ${denialReason}`
            : `${E.error} you don't have permission to use this command in this server.`;
          return message.reply(errorMsg).catch(() => {});
        }
      } catch (err) {
        console.error("command access check failed:", err.message);
      }
    }

    // ─── RUN THROUGH THE UNIVERSAL PREFIX HANDLER ───
    try {
      const result = await runPrefixCommand({
        client,
        message,
        command,
        displayName,
        parseText,
        forcedGroup,
        forcedSub,
        prefix,
      });
      if (result?.message) {
        return message.reply(result.message).catch(() => {});
      }
    } catch (err) {
      console.error(`prefix execution error for ${typedName}:`, err.message);
      message
        .reply(`${E.error} something went wrong with that prefix command.`)
        .catch(() => {});
    }
  },
};
