// utils/modules.js
// Single source of truth for command groups ("plugins"). Used by /help,
// /toggle and the toggle checks.

const MODULES = {
  ai: {
    label: "AI & Chat",
    emoji: "<:Chrxmaticc_AI:1480094799292928132>",
    color: 0x9146ff,
    commands: [
      "agent", "ai", "ask", "chat", "image", "imagine", "mode", "model",
      "summarize", "debate", "quote", "code-generate", "caveman", "memory",
      "persona", "settings",
    ],
  },
  fun: {
    label: "Fun & Games",
    emoji: "<:Steam_Happy:1522345549032853515>",
    color: 0xf1c40f,
    commands: ["games", "binary", "emoji", "font", "confess", "rp", "phone", "giveaway", "weather", "qr"],
  },
  economy: {
    label: "Economy & RPG",
    emoji: "<:agreed:1525639597135237131>",
    color: 0x00ff00,
    commands: ["merits", "dungeon", "dungeon-prestige", "mining", "farm", "pets", "trade", "economy"],
  },
  customization: {
    label: "Customization",
    emoji: "<:Settings:1525601248278216725>",
    color: 0xff69b4,
    commands: [
      "customize", "embed", "customcmd", "alias", "preference", "toggle",
      "prefix", "selfprefix", "autochange", "namestyle", "nick", "boost",
      "cmdaccess", "guild-settings", "automation", "workflow", "welcomer",
      "starboard", "auto-respond", "autoreact", "keyword-responder", "voicemaster",
    ],
  },
  moderation: {
    label: "Moderation",
    emoji: "<:Admin_Badge:1527194281234665622>",
    color: 0xff0000,
    commands: [
      "antinuke", "staff", "pingprotection", "shadow-logs", "snipe",
      "report", "reports", "mod", "moderation", "nuke", "channel",
      "curselock", "drunklock", "quietlock", "honeypot", "verification",
      "uwuify", "ticket", "forum", "thread", "stage", "vanity",
    ],
  },
  utility: {
    label: "Utility",
    emoji: "<:Developer:1525492198035161192>",
    color: 0x7289da,
    commands: [
      "help", "status", "feedback", "video", "link", "website", "backup",
      "stats", "roblox", "owner", "afk",
    ],
  },
  xp: {
    label: "XP & Levels",
    emoji: "<:Discord_EarlySupporter:1222721329296310354>",
    color: 0xe67e22,
    commands: ["xp", "rank", "leaderboard"],
  },
  j2c: {
    label: "Join to Create",
    emoji: "<:Link:1525603398341103806>",
    color: 0x00ffff,
    commands: ["j2c"],
  },
  music: {
    label: "Music",
    emoji: "<:voice:1485005132621152358>",
    color: 0x7c7ce0,
    commands: ["music", "playlist", "filters", "vibe"],
  },
  other: {
    label: "Other",
    emoji: "<:Bot:1525492838727548999>",
    color: 0x95a5a6,
    commands: [],
  },
};

const COMMAND_TO_MODULE = new Map();
for (const [id, mod] of Object.entries(MODULES)) {
  for (const name of mod.commands) {
    if (!COMMAND_TO_MODULE.has(name)) COMMAND_TO_MODULE.set(name, id);
  }
}

function getModuleIdForCommand(name) {
  const key = String(name || "").toLowerCase();
  return COMMAND_TO_MODULE.get(key) || "other";
}

function getModule(id) {
  const key = String(id || "").toLowerCase();
  return Object.prototype.hasOwnProperty.call(MODULES, key) ? MODULES[key] : null;
}

function isValidPlugin(id) {
  const key = String(id || "").toLowerCase();
  return key !== "other" && Object.prototype.hasOwnProperty.call(MODULES, key);
}

function listPluginIds() {
  return Object.keys(MODULES).filter((id) => id !== "other");
}

function moduleCommands(id) {
  const mod = getModule(id);
  return mod ? [...mod.commands] : [];
}

module.exports = {
  MODULES,
  getModuleIdForCommand,
  getModule,
  isValidPlugin,
  listPluginIds,
  moduleCommands,
  COMMAND_TO_MODULE,
};
