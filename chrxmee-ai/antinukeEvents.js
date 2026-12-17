// antinukeEvents.js
// thin wrapper — actual logic lives in cogs/antinuke/.
// kept at root so existing index.js requires don't break.

const { handlers } = require("./cogs/antinuke");
const { AuditLogEvent } = require("discord.js");
const protectionStore = require("./cogs/protection/store");

const MODERATION_ACTIONS = new Map([
  [AuditLogEvent.MemberBanAdd, ["ban", "User banned"]],
  [AuditLogEvent.MemberBanRemove, ["unban", "User unbanned"]],
  [AuditLogEvent.MemberKick, ["kick", "Member kicked"]],
  [AuditLogEvent.ChannelDelete, ["channel_delete", "Channel deleted"]],
  [AuditLogEvent.RoleDelete, ["role_delete", "Role deleted"]],
]);

function setupAntinukeEvents(client) {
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

      const targetId = entry.targetId || entry.target?.id || null;
      const actorId = entry.executorId || entry.executor?.id || null;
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
      console.error("[protection] audit log handling failed:", error.message);
    }
  });
}

module.exports = { setupAntinukeEvents };
