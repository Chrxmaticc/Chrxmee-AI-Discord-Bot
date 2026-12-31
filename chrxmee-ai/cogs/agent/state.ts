// cogs/agent/state.ts — per-server agent config, access checks and undo stack.
// Everything is stored in client.memory (Postgres-backed bot_state) so it survives restarts.

import { PermissionFlagsBits } from "discord.js";
import type { Guild, GuildMember } from "discord.js";
import type { AgentClient, AgentConfig, AgentRun, AgentRunInput } from "./types";

export const UNDO_CAP = 12;

const cfgKey = (guildId: string): string => `agent_cfg_${guildId}`;
const undoKey = (guildId: string): string => `agent_undo_${guildId}`;

export function defaultConfig(): AgentConfig {
  return {
    verified: false,
    enabled: false,
    roles: [],
    verifiedBy: null,
    verifiedAt: null,
    updatedAt: 0,
  };
}

export function getConfig(client: AgentClient, guildId: string): AgentConfig {
  const raw = client.memory?.get(cfgKey(guildId));
  return { ...defaultConfig(), ...(raw && typeof raw === "object" ? (raw as Partial<AgentConfig>) : {}) };
}

export function setConfig(client: AgentClient, guildId: string, patch: Partial<AgentConfig> = {}): AgentConfig {
  const next: AgentConfig = { ...getConfig(client, guildId), ...patch, updatedAt: Date.now() };
  if (client.memory) client.memory.set(cfgKey(guildId), next);
  return next;
}

export function getRuns(client: AgentClient, guildId: string): AgentRun[] {
  const raw = client.memory?.get(undoKey(guildId));
  return Array.isArray(raw) ? (raw as AgentRun[]) : [];
}

export function pendingRuns(client: AgentClient, guildId: string): AgentRun[] {
  return getRuns(client, guildId).filter((r) => !r.undone && Array.isArray(r.undo) && r.undo.length);
}

export function pushRun(client: AgentClient, guildId: string, run: AgentRunInput): AgentRun | null {
  if (!client.memory) return null;
  const stack = getRuns(client, guildId);
  const entry = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    at: Date.now(),
    undone: false,
    ...run,
  } as AgentRun;
  stack.push(entry);
  while (stack.length > UNDO_CAP) stack.shift();
  client.memory.set(undoKey(guildId), stack);
  return entry;
}

export function lastRun(client: AgentClient, guildId: string): AgentRun | null {
  const stack = getRuns(client, guildId);
  for (let i = stack.length - 1; i >= 0; i--) {
    const r = stack[i];
    if (!r.undone && Array.isArray(r.undo) && r.undo.length) return r;
  }
  return null;
}

export function markUndone(client: AgentClient, guildId: string, runId: string): void {
  const stack = getRuns(client, guildId);
  const run = stack.find((r) => r.id === runId);
  if (run) {
    run.undone = true;
    run.undoneAt = Date.now();
    if (client.memory) client.memory.set(undoKey(guildId), stack);
  }
}

/* ── owner + access helpers ── */

export function ownerIds(): string[] {
  const ids = new Set<string>();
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

export function isBotOwner(userId: unknown): boolean {
  return ownerIds().includes(String(userId));
}

export function canVerify(member: GuildMember | null | undefined, guild: Guild | null | undefined): boolean {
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

export function canUseAgent(
  member: GuildMember | null | undefined,
  guild: Guild | null | undefined,
  cfg?: AgentConfig | null
): boolean {
  if (!member || !guild) return false;
  if (canVerify(member, guild)) return true;
  if (cfg?.enabled && Array.isArray(cfg.roles)) {
    return cfg.roles.some((roleId) => member.roles?.cache?.has(roleId));
  }
  return false;
}
