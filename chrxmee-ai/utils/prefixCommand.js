// utils/prefixCommand.js
// Turns a prefix message into a fake interaction so every slash command can
// run from chat: subcommands, groups, named options (`name: value`) and
// positional options all work.

const { MessageFlags } = require("discord.js");
const { getPreferences, installPreferenceHooks } = require("./preferences");
const { isCommandDisabled } = require("./toggles");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  agree: "<:agreed:1525639597135237131>",
};

const BUILTIN_NAMES = ["ping", "id", "deploy"];

const OPTION_TYPE = {
  SUB_COMMAND: 1,
  SUB_COMMAND_GROUP: 2,
  STRING: 3,
  INTEGER: 4,
  BOOLEAN: 5,
  USER: 6,
  CHANNEL: 7,
  ROLE: 8,
  MENTIONABLE: 9,
  NUMBER: 10,
  ATTACHMENT: 11,
};

function shiftWord(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return [null, ""];
  const m = trimmed.match(/^(\S+)\s*([\s\S]*)$/);
  return [m[1], m[2] || ""];
}

function tokenize(text) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(text || ""))) !== null) {
    out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  }
  return out;
}

function parseBool(v) {
  const s = String(v ?? "").trim().toLowerCase();
  if (["true", "yes", "on", "1", "enable", "enabled"].includes(s)) return true;
  if (["false", "no", "off", "0", "disable", "disabled"].includes(s)) return false;
  return null;
}

function isId(v) {
  return /^\d{17,20}$/.test(String(v || ""));
}

function findMemberByName(message, raw) {
  const guild = message.guild;
  if (!guild) return null;
  const name = String(raw || "").replace(/^@/, "").toLowerCase();
  if (!name) return null;
  return guild.members.cache.find((m) =>
    m.user.username.toLowerCase() === name ||
    (m.nickname || "").toLowerCase() === name ||
    (m.user.globalName || "").toLowerCase() === name ||
    m.user.tag.toLowerCase() === name
  ) || null;
}

function findChannelByName(message, raw) {
  const guild = message.guild;
  if (!guild) return null;
  const name = String(raw || "").replace(/^#/, "").toLowerCase();
  if (!name) return null;
  return guild.channels.cache.find((c) => String(c.name || "").toLowerCase() === name) || null;
}

function findRoleByName(message, raw) {
  const guild = message.guild;
  if (!guild) return null;
  const name = String(raw || "").replace(/^@/, "").toLowerCase();
  if (!name) return null;
  return guild.roles.cache.find((r) => String(r.name || "").toLowerCase() === name) || null;
}

async function resolveUserById(message, id) {
  const client = message.client;
  const cached = client.users.cache.get(id);
  if (cached) return cached;
  const member = message.guild?.members?.cache?.get(id);
  if (member) return member.user;
  return await client.users.fetch(id).catch(() => null);
}

async function resolveUser(message, raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  let id = null;
  const mm = s.match(/^<@!?(\d+)>$/);
  if (mm) id = mm[1];
  if (!id && isId(s)) id = s;
  if (id) return resolveUserById(message, id);
  const member = findMemberByName(message, s);
  if (member) return member.user;
  if (message.guild) {
    try {
      const found = await message.guild.members.search({ query: s.replace(/^@/, ""), limit: 1 });
      const first = found?.first?.();
      if (first) return first.user;
    } catch {}
  }
  return null;
}

async function resolveMember(message, raw) {
  const s = String(raw || "").trim();
  if (!s || !message.guild) return null;
  let id = null;
  const mm = s.match(/^<@!?(\d+)>$/);
  if (mm) id = mm[1];
  if (!id && isId(s)) id = s;
  if (id) {
    const cached = message.guild.members.cache.get(id);
    if (cached) return cached;
    return await message.guild.members.fetch(id).catch(() => null);
  }
  const found = findMemberByName(message, s);
  if (found) return found;
  try {
    const res = await message.guild.members.search({ query: s.replace(/^@/, ""), limit: 1 });
    return res?.first?.() || null;
  } catch {
    return null;
  }
}

async function resolveChannel(message, raw) {
  const s = String(raw || "").trim();
  if (!s || !message.guild) return null;
  let id = null;
  const mm = s.match(/^<#(\d+)>$/);
  if (mm) id = mm[1];
  if (!id && isId(s)) id = s;
  if (id) {
    const cached = message.guild.channels.cache.get(id);
    if (cached) return cached;
    return await message.guild.channels.fetch(id).catch(() => null);
  }
  const byName = findChannelByName(message, s);
  if (byName) return byName;
  try {
    const list = await message.guild.channels.fetch();
    return list.find((c) => c && String(c.name || "").toLowerCase() === s.replace(/^#/, "").toLowerCase()) || null;
  } catch {
    return null;
  }
}

async function resolveRole(message, raw) {
  const s = String(raw || "").trim();
  if (!s || !message.guild) return null;
  let id = null;
  const mm = s.match(/^<@&(\d+)>$/);
  if (mm) id = mm[1];
  if (!id && isId(s)) id = s;
  if (id) {
    const cached = message.guild.roles.cache.get(id);
    if (cached) return cached;
    return await message.guild.roles.fetch(id).catch(() => null);
  }
  return findRoleByName(message, s);
}

async function resolveMentionable(message, raw) {
  const s = String(raw || "").trim();
  if (!s || !message.guild) return null;
  if (/^<@&\d+>$/.test(s)) return resolveRole(message, s);
  if (/^<@!?\d+>$/.test(s)) return resolveMember(message, s);
  if (isId(s)) {
    const role = message.guild.roles.cache.get(s);
    if (role) return role;
    const member = message.guild.members.cache.get(s);
    if (member) return member;
    const fetchedRole = await message.guild.roles.fetch(s).catch(() => null);
    if (fetchedRole) return fetchedRole;
    return await message.guild.members.fetch(s).catch(() => null);
  }
  const role = findRoleByName(message, s);
  if (role) return role;
  return resolveMember(message, s);
}

function probeType(def, token, message) {
  const t = def.type;
  const s = String(token ?? "");
  if (t === OPTION_TYPE.STRING) return true;
  if (t === OPTION_TYPE.INTEGER) return /^-?\d+$/.test(s);
  if (t === OPTION_TYPE.NUMBER) return /^-?\d+(\.\d+)?$/.test(s);
  if (t === OPTION_TYPE.BOOLEAN) return /^(true|false|yes|no|on|off|1|0)$/i.test(s);
  if (t === OPTION_TYPE.USER) return /^<@!?\d+>$/.test(s) || isId(s) || !!findMemberByName(message, s);
  if (t === OPTION_TYPE.CHANNEL) return /^<#\d+>$/.test(s) || isId(s) || !!findChannelByName(message, s);
  if (t === OPTION_TYPE.ROLE) return /^<@&\d+>$/.test(s) || isId(s) || !!findRoleByName(message, s);
  if (t === OPTION_TYPE.MENTIONABLE) {
    return /^<@!?\d+>$/.test(s) || /^<@&\d+>$/.test(s) || isId(s) || !!findMemberByName(message, s) || !!findRoleByName(message, s);
  }
  return false;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const OPTION_ALIASES = { desc: "description", msg: "message" };

// Pull out `name: value` / `name=value` chunks and leave the rest as positional text.
function splitNamed(text, defs) {
  const named = {};
  if (!text) return { positional: "", named };
  const canon = new Map();
  for (const d of defs) canon.set(String(d.name).toLowerCase(), d.name);
  for (const [alias, real] of Object.entries(OPTION_ALIASES)) {
    if (!canon.has(alias) && canon.has(real)) canon.set(alias, real);
  }
  const names = [...canon.keys()].sort((a, b) => b.length - a.length);
  if (!names.length) return { positional: text, named };
  const re = new RegExp(`(^|\\s)(${names.map(escapeRegExp).join("|")})\\s*[:=]\\s*`, "gi");
  const matches = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    matches.push({ name: canon.get(m[2].toLowerCase()), start: m.index, end: re.lastIndex });
    if (m[0].length === 0) re.lastIndex += 1;
  }
  if (!matches.length) return { positional: text, named };
  const positional = text.slice(0, matches[0].start).trim();
  const leftover = [];
  const defByName = new Map(defs.map((d) => [d.name, d]));
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : text.length;
    let value = text.slice(cur.end, nextStart).trim();
    if (value.length >= 2 && ((value[0] === '"' && value[value.length - 1] === '"') || (value[0] === "'" && value[value.length - 1] === "'"))) {
      value = value.slice(1, -1);
    }
    if (value !== "") {
      const def = defByName.get(cur.name);
      if (def && def.type === OPTION_TYPE.STRING && /^https?:\/\//i.test(value) && /\s/.test(value)) {
        const sp = value.search(/\s/);
        const rest = value.slice(sp + 1).trim();
        if (rest) leftover.push(rest);
        value = value.slice(0, sp).trim();
      }
      named[cur.name] = value;
    }
  }
  return { positional: [positional, ...leftover].filter(Boolean).join(" "), named };
}

async function parseOptions(text, defs, message) {
  const rawByName = new Map();
  const missing = [];
  const errors = [];
  const { positional, named } = splitNamed(String(text || "").trim(), defs);
  for (const def of defs) {
    if (Object.prototype.hasOwnProperty.call(named, def.name)) rawByName.set(def.name, named[def.name]);
  }

  const tokens = tokenize(positional).map((t) => ({ t, used: false }));
  const firstUnfilled = (types) => defs.find((d) => !rawByName.has(d.name) && types.includes(d.type) && d.type !== OPTION_TYPE.STRING);

  // Mentions jump straight to the option that wants them.
  for (const tok of tokens) {
    if (tok.used) continue;
    let def = null;
    if (/^<@&\d+>$/.test(tok.t)) def = firstUnfilled([OPTION_TYPE.ROLE, OPTION_TYPE.MENTIONABLE]);
    else if (/^<@!?\d+>$/.test(tok.t)) def = firstUnfilled([OPTION_TYPE.USER, OPTION_TYPE.MENTIONABLE]);
    else if (/^<#\d+>$/.test(tok.t)) def = firstUnfilled([OPTION_TYPE.CHANNEL]);
    else if (tok.t.startsWith("@") && tok.t.length > 1) {
      const roleDef = firstUnfilled([OPTION_TYPE.ROLE, OPTION_TYPE.MENTIONABLE]);
      const userDef = firstUnfilled([OPTION_TYPE.USER, OPTION_TYPE.MENTIONABLE]);
      const roleMatch = roleDef && findRoleByName(message, tok.t);
      const userMatch = userDef && findMemberByName(message, tok.t);
      if (roleMatch && userMatch) def = defs.indexOf(userDef) < defs.indexOf(roleDef) ? userDef : roleDef;
      else if (roleMatch) def = roleDef;
      else if (userMatch) def = userDef;
    } else if (tok.t.startsWith("#") && tok.t.length > 1) {
      const chDef = firstUnfilled([OPTION_TYPE.CHANNEL]);
      if (chDef && findChannelByName(message, tok.t)) def = chDef;
    }
    if (def) {
      rawByName.set(def.name, tok.t);
      tok.used = true;
    }
  }

  // Remaining tokens fill options in the order they were defined.
  for (let di = 0; di < defs.length; di++) {
    const def = defs[di];
    if (rawByName.has(def.name)) continue;
    if (def.type === OPTION_TYPE.ATTACHMENT) continue;
    const idx = tokens.findIndex((t) => !t.used);
    if (idx === -1) break;
    const token = tokens[idx].t;
    if (!probeType(def, token, message)) continue;

    if (def.type === OPTION_TYPE.STRING) {
      const remaining = tokens.filter((t) => !t.used);
      const later = defs.slice(di + 1).filter((d) => !rawByName.has(d.name));
      const laterRequired = later.some((d) => d.required);
      const laterTyped = later.filter((d) => [OPTION_TYPE.USER, OPTION_TYPE.CHANNEL, OPTION_TYPE.ROLE, OPTION_TYPE.MENTIONABLE].includes(d.type));
      const hasLaterTypedToken = laterTyped.length > 0 && remaining.slice(1).some((rt) => laterTyped.some((d) => probeType(d, rt.t, message)));
      const hasChoices = Array.isArray(def.choices) && def.choices.length > 0;
      if (hasChoices || laterRequired || hasLaterTypedToken) {
        rawByName.set(def.name, token);
        tokens[idx].used = true;
      } else {
        rawByName.set(def.name, remaining.map((t) => t.t).join(" "));
        for (const t of remaining) t.used = true;
      }
    } else {
      rawByName.set(def.name, token);
      tokens[idx].used = true;
    }
  }

  const entries = new Map();
  for (const def of defs) {
    if (!rawByName.has(def.name)) {
      if (def.type === OPTION_TYPE.ATTACHMENT) {
        const att = message.attachments?.first?.() || null;
        if (att) entries.set(def.name, { def, raw: att.url || att.name || "attachment", value: att });
        else if (def.required) missing.push(def.name);
        continue;
      }
      if (def.required) missing.push(def.name);
      continue;
    }

    let raw = rawByName.get(def.name);
    if (typeof raw === "string") raw = raw.trim();
    if (raw === "") {
      if (def.required) missing.push(def.name);
      continue;
    }

    let value = raw;
    let err = null;
    if (def.type === OPTION_TYPE.STRING) {
      value = raw;
      if (Array.isArray(def.choices) && def.choices.length) {
        const choice = def.choices.find((c) =>
          String(c.value).toLowerCase() === String(raw).toLowerCase() ||
          String(c.name).toLowerCase() === String(raw).toLowerCase()
        );
        if (!choice) {
          errors.push(`\`${def.name}\` must be one of: ${def.choices.map((c) => c.value).join(", ")}`);
          continue;
        }
        value = choice.value;
      }
      if (def.max_length && value.length > def.max_length) {
        errors.push(`\`${def.name}\` is too long (max ${def.max_length} characters)`);
        continue;
      }
      if (def.min_length && value.length < def.min_length) {
        errors.push(`\`${def.name}\` is too short (min ${def.min_length} characters)`);
        continue;
      }
    } else if (def.type === OPTION_TYPE.INTEGER) {
      const n = parseInt(raw, 10);
      if (!Number.isFinite(n)) err = `\`${def.name}\` must be a whole number`;
      else value = n;
    } else if (def.type === OPTION_TYPE.NUMBER) {
      const n = Number(raw);
      if (!Number.isFinite(n)) err = `\`${def.name}\` must be a number`;
      else value = n;
    } else if (def.type === OPTION_TYPE.BOOLEAN) {
      const b = parseBool(raw);
      if (b === null) err = `\`${def.name}\` must be true or false`;
      else value = b;
    } else if (def.type === OPTION_TYPE.USER) {
      value = await resolveUser(message, raw);
      if (!value) err = `could not find user \`${raw}\``;
    } else if (def.type === OPTION_TYPE.ROLE) {
      value = await resolveRole(message, raw);
      if (!value) err = `could not find role \`${raw}\``;
    } else if (def.type === OPTION_TYPE.CHANNEL) {
      value = await resolveChannel(message, raw);
      if (!value) err = `could not find channel \`${raw}\``;
    } else if (def.type === OPTION_TYPE.MENTIONABLE) {
      value = await resolveMentionable(message, raw);
      if (!value) err = `could not find user or role \`${raw}\``;
    } else if (def.type === OPTION_TYPE.ATTACHMENT) {
      value = message.attachments?.first?.() || null;
      if (!value) err = `attach a file to your message for \`${def.name}\``;
    }

    if (err) {
      errors.push(err);
      continue;
    }
    if ((def.type === OPTION_TYPE.INTEGER || def.type === OPTION_TYPE.NUMBER) && typeof value === "number") {
      if (def.min_value !== undefined && value < def.min_value) {
        errors.push(`\`${def.name}\` must be at least ${def.min_value}`);
        continue;
      }
      if (def.max_value !== undefined && value > def.max_value) {
        errors.push(`\`${def.name}\` must be at most ${def.max_value}`);
        continue;
      }
    }
    entries.set(def.name, { def, raw, value });
  }

  return { entries, missing, errors };
}

function buildUsage(prefix, displayName, group, sub, defs) {
  const parts = [`${prefix}${displayName}`];
  if (group) parts.push(group);
  if (sub) parts.push(sub);
  for (const d of defs || []) parts.push(d.required ? `<${d.name}>` : `[${d.name}]`);
  return parts.join(" ");
}

async function parseCommandArgs({ command, parseText, forcedGroup, forcedSub, message, prefix, displayName }) {
  let meta;
  try {
    meta = command.data.toJSON();
  } catch {
    meta = { name: command.data?.name || displayName, options: [] };
  }
  const top = meta.options || [];
  const hasSubs = top.some((o) => o.type === OPTION_TYPE.SUB_COMMAND);
  const hasGroups = top.some((o) => o.type === OPTION_TYPE.SUB_COMMAND_GROUP);
  let group = null;
  let sub = null;
  let optionDefs = [];
  let text = String(parseText || "").trim();

  if (forcedGroup) {
    const grp = top.find((o) => o.type === OPTION_TYPE.SUB_COMMAND_GROUP && o.name === String(forcedGroup).toLowerCase());
    if (!grp) return { error: `${E.error} unknown command group.` };
    group = grp.name;
    if (forcedSub) {
      const sb = (grp.options || []).find((o) => o.type === OPTION_TYPE.SUB_COMMAND && o.name === String(forcedSub).toLowerCase());
      if (!sb) return { error: `${E.error} unknown subcommand \`${forcedSub}\`.` };
      sub = sb.name;
      optionDefs = sb.options || [];
    } else {
      const [w, rest] = shiftWord(text);
      const sb = (grp.options || []).find((o) => o.type === OPTION_TYPE.SUB_COMMAND && o.name === String(w || "").toLowerCase());
      if (!sb) {
        const names = (grp.options || []).filter((o) => o.type === OPTION_TYPE.SUB_COMMAND).map((o) => o.name);
        return {
          error: `${E.error} ${w ? `unknown subcommand \`${w}\`.` : "pick a subcommand."}\nusage: \`${prefix}${displayName} ${group} <${names.slice(0, 8).join("|")}${names.length > 8 ? "|..." : ""}>\``,
        };
      }
      sub = sb.name;
      optionDefs = sb.options || [];
      text = rest;
    }
  } else if (forcedSub) {
    const sb = top.find((o) => o.type === OPTION_TYPE.SUB_COMMAND && o.name === String(forcedSub).toLowerCase());
    if (!sb) return { error: `${E.error} unknown subcommand \`${forcedSub}\`.` };
    sub = sb.name;
    optionDefs = sb.options || [];
  } else if (hasGroups || hasSubs) {
    const [w0, r0] = shiftWord(text);
    const grp = top.find((o) => o.type === OPTION_TYPE.SUB_COMMAND_GROUP && o.name === String(w0 || "").toLowerCase());
    if (grp) {
      group = grp.name;
      text = r0;
      const [w1, r1] = shiftWord(text);
      const sb = (grp.options || []).find((o) => o.type === OPTION_TYPE.SUB_COMMAND && o.name === String(w1 || "").toLowerCase());
      if (!sb) {
        const names = (grp.options || []).filter((o) => o.type === OPTION_TYPE.SUB_COMMAND).map((o) => o.name);
        return {
          error: `${E.error} ${w1 ? `unknown subcommand \`${w1}\`.` : "pick a subcommand."}\nusage: \`${prefix}${displayName} ${group} <${names.slice(0, 8).join("|")}${names.length > 8 ? "|..." : ""}>\``,
        };
      }
      sub = sb.name;
      optionDefs = sb.options || [];
      text = r1;
    } else {
      const sb = top.find((o) => o.type === OPTION_TYPE.SUB_COMMAND && o.name === String(w0 || "").toLowerCase());
      if (sb) {
        sub = sb.name;
        optionDefs = sb.options || [];
        text = r0;
      } else {
        const defName = command.defaultSubcommand || command.prefix?.defaultSubcommand || null;
        const def = defName ? top.find((o) => o.type === OPTION_TYPE.SUB_COMMAND && o.name === String(defName).toLowerCase()) : null;
        if (def) {
          sub = def.name;
          optionDefs = def.options || [];
        } else {
          const names = [
            ...top.filter((o) => o.type === OPTION_TYPE.SUB_COMMAND).map((o) => o.name),
            ...top.filter((o) => o.type === OPTION_TYPE.SUB_COMMAND_GROUP).map((o) => o.name),
          ];
          const list = names.slice(0, 20).join(", ");
          return {
            error: `${E.error} ${w0 ? `unknown subcommand \`${w0}\`.` : "pick a subcommand."}${list ? ` available: ${list}` : ""}\nusage: \`${prefix}${displayName}${names.length ? ` <${names.slice(0, 6).join("|")}${names.length > 6 ? "|..." : ""}>` : ""}\``,
          };
        }
      }
    }
  } else {
    optionDefs = top;
  }

  // `!alias add snipe clear cs` means target `snipe clear`, alias `cs`.
  // Use quotes for a multi-word alias: `!alias add snipe clear "clear all"`.
  if (command?.data?.name === "alias" && sub === "add" && text && !/\b(command|alias)\s*[:=]/i.test(text)) {
    const tokens = tokenize(text);
    if (tokens.length >= 2) {
      const aliasRaw = tokens[tokens.length - 1];
      const targetRaw = tokens.slice(0, -1).join(" ");
      text = `command: ${targetRaw} alias: ${aliasRaw}`;
    }
  }

  // `!say hello everyone #general` keeps the whole message and pulls the
  // trailing channel out when it matches a real channel.
  if (command?.data?.name === "say" && text && !/\b(message|channel)\s*[:=]/i.test(text)) {
    const tail = text.match(/^(.*\S)\s+(<#\d+>|#[^\s]+)$/s);
    if (tail) {
      const ch = await resolveChannel(message, tail[2]).catch(() => null);
      if (ch) text = `message: ${tail[1]} channel: ${tail[2]}`;
    }
  }

  // `!toggle command snipe clear false` keeps the subcommand path as the name.
  if (command?.data?.name === "toggle" && sub === "command" && text && !/\b(name|enabled)\s*[:=]/i.test(text)) {
    const m = text.match(/^(.*\S)\s+(true|false|yes|no|on|off|enable|disable|enabled|disabled)$/i);
    if (m) text = `name: ${m[1]} enabled: ${m[2]}`;
  }

  const parsed = await parseOptions(text, optionDefs, message);
  return { group, sub, optionDefs, defaultMemberPermissions: meta.default_member_permissions ?? null, ...parsed };
}

function normalizePayload(options) {
  if (typeof options === "string") return { content: options };
  if (!options || typeof options !== "object") return { content: "done." };
  const payload = {};
  if (typeof options.content === "string" && options.content !== "") payload.content = options.content;
  if (Array.isArray(options.embeds) && options.embeds.length) payload.embeds = options.embeds;
  if (Array.isArray(options.components) && options.components.length) payload.components = options.components;
  if (options.files && options.files.length) payload.files = options.files;
  if (options.allowedMentions) payload.allowedMentions = options.allowedMentions;

  let flags = 0;
  if (options.flags !== undefined) {
    if (Array.isArray(options.flags)) flags = options.flags.reduce((a, b) => a | Number(b || 0), 0);
    else flags = Number(options.flags) || 0;
  }
  if (options.ephemeral) flags |= MessageFlags.Ephemeral;
  flags &= ~MessageFlags.Ephemeral;
  if (flags) payload.flags = flags;

  if (!Object.keys(payload).length) return { content: "done." };
  return payload;
}

function makeFakeInteraction({ client, message, commandName, group, sub, entries }) {
  let replyMessage = null;
  let replied = false;
  let deferred = false;

  const getEntry = (name) => entries.get(String(name)) || null;

  const options = {
    getSubcommandGroup: () => group || null,
    getSubcommand: () => sub || null,
    getString: (name) => {
      const e = getEntry(name);
      if (!e) return null;
      return e.def.type === OPTION_TYPE.STRING ? e.value : null;
    },
    getInteger: (name) => {
      const e = getEntry(name);
      if (!e) return null;
      if (e.def.type !== OPTION_TYPE.INTEGER && e.def.type !== OPTION_TYPE.NUMBER) return null;
      return Math.trunc(Number(e.value));
    },
    getNumber: (name) => {
      const e = getEntry(name);
      if (!e) return null;
      if (e.def.type !== OPTION_TYPE.INTEGER && e.def.type !== OPTION_TYPE.NUMBER) return null;
      return Number(e.value);
    },
    getBoolean: (name) => {
      const e = getEntry(name);
      if (!e) return null;
      return e.def.type === OPTION_TYPE.BOOLEAN ? Boolean(e.value) : null;
    },
    getUser: (name) => {
      const e = getEntry(name);
      return e && e.def.type === OPTION_TYPE.USER ? e.value : null;
    },
    getChannel: (name) => {
      const e = getEntry(name);
      return e && e.def.type === OPTION_TYPE.CHANNEL ? e.value : null;
    },
    getRole: (name) => {
      const e = getEntry(name);
      return e && e.def.type === OPTION_TYPE.ROLE ? e.value : null;
    },
    getMentionable: (name) => {
      const e = getEntry(name);
      return e && e.def.type === OPTION_TYPE.MENTIONABLE ? e.value : null;
    },
    getAttachment: (name) => {
      const e = getEntry(name);
      if (e && e.def.type === OPTION_TYPE.ATTACHMENT) return e.value;
      return message.attachments?.first?.() || null;
    },
    getFocused: () => "",
    data: [],
  };

  const sendReply = async (payload) => {
    if (payload.flags) {
      // Components V2 replies work best as normal channel messages when the reply
      // reference is rejected by Discord.
      return await message.reply(payload).catch(() => message.channel.send(payload).catch(() => null));
    }
    return await message.reply(payload).catch(() => message.channel.send(payload).catch(() => null));
  };

  const fake = {
    __prefix: true,
    isPrefix: true,
    id: message.id,
    applicationId: client.user?.id,
    type: 2,
    commandName,
    user: message.author,
    member: message.member || null,
    memberPermissions: message.member?.permissions || null,
    guild: message.guild || null,
    guildId: message.guildId || null,
    channel: message.channel,
    channelId: message.channelId,
    client,
    createdTimestamp: message.createdTimestamp,
    locale: "en-US",
    options,
    get replied() { return replied; },
    get deferred() { return deferred; },
    inGuild: () => !!message.guildId,
    inCachedGuild: () => !!message.guild,
    inRawGuild: () => !!message.guild,
    isChatInputCommand: () => true,
    isCommand: () => true,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isAnySelectMenu: () => false,
    isModalSubmit: () => false,
    isAutocomplete: () => false,
    isContextMenuCommand: () => false,
    isMessageComponent: () => false,
    async reply(payload) {
      if (replied && replyMessage) {
        const p = normalizePayload(payload);
        return message.channel.send(p).catch(() => null);
      }
      replied = true;
      replyMessage = await sendReply(normalizePayload(payload));
      return replyMessage;
    },
    async deferReply() {
      deferred = true;
      try { if (message.channel?.sendTyping) message.channel.sendTyping().catch(() => {}); } catch {}
      return null;
    },
    async editReply(payload) {
      const p = normalizePayload(payload);
      if (replyMessage) {
        const edited = await replyMessage.edit(p).catch(() => null);
        if (edited) return edited;
      }
      replied = true;
      replyMessage = await sendReply(p) || replyMessage;
      return replyMessage;
    },
    async followUp(payload) {
      const p = normalizePayload(payload);
      return message.channel.send(p).catch(() => null);
    },
    async deleteReply() {
      if (replyMessage) await replyMessage.delete().catch(() => {});
      replyMessage = null;
    },
    async fetchReply() {
      return replyMessage;
    },
    async update(payload) {
      return fake.editReply(payload);
    },
    async deferUpdate() {
      return null;
    },
    async showModal(modal) {
      const title = modal?.data?.title || modal?.title || "that step";
      await fake.reply(`${E.error} **${title}** needs a popup form. popups only work with the slash command, so use \`/${commandName}\` for this one.`);
      return null;
    },
    async awaitModalSubmit() {
      return null;
    },
    async respond() {},
  };
  return fake;
}

async function runPrefixCommand({ client, message, command, displayName, parseText, forcedGroup, forcedSub, prefix }) {
  // respect per-server command and plugin toggles
  if (client.pool && message.guildId) {
    const disabled = await isCommandDisabled(client.pool, message.guildId, command.data.name).catch(() => false);
    if (disabled) {
      return { message: `${E.error} \`${command.data.name}\` is disabled in this server. an admin can turn it on with \`/toggle\`.` };
    }
  }

  const parsed = await parseCommandArgs({ command, parseText, forcedGroup, forcedSub, message, prefix, displayName });
  if (parsed.error) return { message: parsed.error };

  const { group, sub, optionDefs, entries, missing, errors } = parsed;

  // subcommands can be turned off on their own with /toggle command
  if (client.pool && message.guildId && sub) {
    const subPath = [command.data.name, group, sub].filter(Boolean).join(" ");
    const subDisabled = await isCommandDisabled(client.pool, message.guildId, command.data.name, subPath).catch(() => false);
    if (subDisabled) {
      return { message: `${E.error} \`/${subPath}\` is disabled in this server. an admin can turn it on with \`/toggle\`.` };
    }
  }

  // Slash commands can limit who sees them with default_member_permissions.
  // Prefix commands must enforce the same rule by hand.
  if (parsed.defaultMemberPermissions && message.guildId && message.member) {
    let required = 0n;
    try { required = BigInt(parsed.defaultMemberPermissions); } catch { required = 0n; }
    let allowed = false;
    try {
      allowed = required === 0n
        ? message.member.permissions.has(8n) // 0 = hidden for everyone, admins only
        : message.member.permissions.has(required);
    } catch { allowed = false; }
    if (!allowed) {
      return { message: `${E.error} you need the right permissions to use this command.` };
    }
  }

  const usage = buildUsage(prefix, displayName, group, sub, optionDefs);

  if (errors.length || missing.length) {
    const head = errors.length
      ? errors.join("; ")
      : `missing: ${missing.map((n) => `\`${n}\``).join(", ")}`;
    const lines = [`${E.error} ${head}`, `usage: \`${usage}\``];
    if ((optionDefs || []).length) lines.push("-# tip: fill options by name with `name: value`.");
    return { message: lines.join("\n") };
  }

  const interaction = makeFakeInteraction({
    client,
    message,
    commandName: command.data.name,
    group,
    sub,
    entries,
  });
  try {
    const prefs = await getPreferences(client.pool, message.author.id);
    installPreferenceHooks(interaction, prefs);
  } catch {}
  await command.execute(interaction, client);
  return { ok: true };
}

module.exports = {
  BUILTIN_NAMES,
  OPTION_TYPE,
  runPrefixCommand,
  parseCommandArgs,
  parseOptions,
  splitNamed,
  tokenize,
  makeFakeInteraction,
  normalizePayload,
  buildUsage,
};
