// antinukeEvents.ts
// thin wrapper — actual logic lives in cogs/antinuke/.
// kept at root so existing index.js requires don't break.

import { AuditLogEvent } from "discord.js";
import type { Client, Guild } from "discord.js";

interface AntinukeHandlersModule {
  handlers: {
    install(client: Client): void;
  };
}

interface GuildSettings {
  staff_role_id?: string | null;
  points_per_mod?: number | null;
}

interface ProtectionStoreModule {
  getGuildSettings(guildId: string): Promise<GuildSettings | null>;
  logProtection(
    client: Client,
    guild: Guild,
    action: string,
    details: { actorId: string | null; targetId: string | null; details: string }
  ): Promise<unknown>;
  addStaffPoints(guildId: string, actorId: string, points: number): Promise<unknown>;
}

const { handlers } = require("./cogs/antinuke") as AntinukeHandlersModule;
const protectionStore = require("./cogs/protection/store") as ProtectionStoreModule;

type BotClient = Client & { pool?: unknown };

const MODERATION_ACTIONS = new Map<AuditLogEvent, [string, string]>([
  [AuditLogEvent.MemberBanAdd, ["ban", "User banned"]],
  [AuditLogEvent.MemberBanRemove, ["unban", "User unbanned"]],
  [AuditLogEvent.MemberKick, ["kick", "Member kicked"]],
  [AuditLogEvent.ChannelDelete, ["channel_delete", "Channel deleted"]],
  [AuditLogEvent.RoleDelete, ["role_delete", "Role deleted"]],
]);

export function setupAntinukeEvents(client: BotClient): void {
  handlers.install(client);
  client.on("guildAuditLogEntryCreate", async (entry, guild) => {
    try {
      if (!guild || !client.pool) return;
      let action = MODERATION_ACTIONS.get(entry.action);
      if (entry.action === AuditLogEvent.MemberUpdate &&
          entry.changes?.some((change) => change.key === "communication_disabled_until" && change.new)) {
        action = ["timeout", "Member timed out"];
      }
      if (!action) return;

      const target = entry.target as { id?: string } | null | undefined;
      const executor = entry.executor as { id?: string } | null | undefined;
      const targetId = entry.targetId || target?.id || null;
      const actorId = entry.executorId || executor?.id || null;
      const settings = await protectionStore.getGuildSettings(guild.id);
      await protectionStore.logProtection(client, guild, action[0], {
        actorId,
        targetId,
        details: `${action[1]}${entry.reason ? `: ${entry.reason}` : ""}`,
      });

      if (actorId && actorId !== client.user?.id && settings?.staff_role_id) {
        const actor = await guild.members.fetch(actorId).catch(() => null);
        if (actor?.roles.cache.has(String(settings.staff_role_id))) {
          await protectionStore.addStaffPoints(
            guild.id,
            actorId,
            Math.max(0, Number(settings.points_per_mod) || 0)
          );
        }
      }
    } catch (error) {
      console.error("[protection] audit log handling failed:", error instanceof Error ? error.message : String(error));
    }
  });
}
