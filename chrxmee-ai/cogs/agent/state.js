// cogs/agent/state.js — per-server agent config, access checks and undo stack.
// Everything is stored in client.memory (Postgres-backed bot_state) so it survives restarts.

const { PermissionFlagsBits } = require("discord.js");

const UNDO_CAP = 12;

const cfgKey = (guildId) => `agent_cfg_${guildId}`;
const undoKey = (guildId) => `agent_undo_${guildId}`;

function defaultConfig() {
  return {
    verified: false,
    enabled: false,
    roles: [],
    verifiedBy: null,
    verifiedAt: null,
    updatedAt: 0,
  };
}

function getConfig(client, guildId) {
  const raw = client.memory?.get(cfgKey(guildId));
  return { ...defaultConfig(), ...(raw && typeof raw === "object" ? raw : {}) };
}

function setConfig(client, guildId, patch = {}) {
  const next = { ...getConfig(client, guildId), ...patch, updatedAt: Date.now() };
  if (client.memory) client.memory.set(cfgKey(guildId), next);
  return next;
}

function getRuns(client, guildId) {
  const raw = client.memory?.get(undoKey(guildId));
  return Array.isArray(raw) ? raw : [];
}

function pendingRuns(client, guildId) {
  return getRuns(client, guildId).filter(r => !r.undone && Array.isArray(r.undo) && r.undo.length);
}

function pushRun(client, guildId, run) {
  if (!client.memory) return null;
  const stack = getRuns(client, guildId);
  const entry = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    at: Date.now(),
    undone: false,
    ...run,
  };
  stack.push(entry);
  while (stack.length > UNDO_CAP) stack.shift();
  client.memory.set(undoKey(guildId), stack);
  return entry;
}

function lastRun(client, guildId) {
  const stack = getRuns(client, guildId);
  for (let i = stack.length - 1; i >= 0; i--) {
    const r = stack[i];
    if (!r.undone && Array.isArray(r.undo) && r.undo.length) return r;
  }
  return null;
}

function markUndone(client, guildId, runId) {
  const stack = getRuns(client, guildId);
  const run = stack.find(r => r.id === runId);
  if (run) {
    run.undone = true;
    run.undoneAt = Date.now();
    if (client.memory) client.memory.set(undoKey(guildId), stack);
  }
}

/* ── owner + access helpers ── */

function ownerIds() {
  const ids = new Set();
  const raw = [
    process.env.OWNER_ID,
    process.env.OWNER_ID2,
    ...(process.env.OWNER_IDS || "").split(","),
  ];
  for (const v of raw) {
    if (v && String(v).trim()) ids.add(String(v).trim());
  }
  return [...ids];
}

function isBotOwner(userId) {
  return ownerIds().includes(String(userId));
}

function canVerify(member, guild) {
  if (!member || !guild) return false;
  if (isBotOwner(member.id)) return true;
  if (member.id === guild.ownerId) return true;
  try {
    return Boolean(
      member.permissions?.has(PermissionFlagsBits.Administrator) ||
      member.permissions?.has(PermissionFlagsBits.ManageGuild)
    );
  } catch {
    return false;
  }
}

function canUseAgent(member, guild, cfg) {
  if (!member || !guild) return false;
  if (canVerify(member, guild)) return true;
  if (cfg?.enabled && Array.isArray(cfg.roles)) {
    return cfg.roles.some(roleId => member.roles?.cache?.has(roleId));
  }
  return false;
}

module.exports = {
  UNDO_CAP,
  defaultConfig,
  getConfig,
  setConfig,
  getRuns,
  pendingRuns,
  pushRun,
  lastRun,
  markUndone,
  ownerIds,
  isBotOwner,
  canVerify,
  canUseAgent,
};
