const store = require("./store");
const records = require("./records");

const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000;

async function evaluate(client, guild, member, actorId, targetId, channelId) {
  const settings = await store.getGuildSettings(guild.id);
  const rules = Array.isArray(settings?.ping_moderation_rules)
    ? settings.ping_moderation_rules
    : [];
  if (!rules.length || !member) return;

  const count = await records.countRecentPings(
    client,
    guild.id,
    actorId,
    settings.ping_moderation_window_hours
  );
  const rule = rules
    .filter((entry) => Number.isInteger(Number(entry.threshold)) && Number(entry.threshold) > 0 && Number(entry.threshold) <= count)
    .sort((left, right) => Number(right.threshold) - Number(left.threshold))[0];
  if (!rule || !["timeout", "kick", "ban"].includes(rule.action)) return;

  const recent = await client.pool.query(
    `SELECT 1 FROM audit_logs
     WHERE guild_id = $1 AND event_type = 'ping_moderation_action' AND actor_id = $2
       AND created_at > NOW() - INTERVAL '60 seconds'
     LIMIT 1`,
    [guild.id, actorId]
  );
  if (recent.rowCount) return;

  const reason = `Ping protection: ${count} protected pings in ${settings.ping_moderation_window_hours || 168} hours.`;
  try {
    if (rule.action === "timeout" && member.moderatable) {
      const duration = Math.max(60_000, Math.min(Number(rule.duration_ms) || 60_000, MAX_TIMEOUT_MS));
      await member.timeout(duration, reason);
    } else if (rule.action === "kick" && member.kickable) {
      await member.kick(reason);
    } else if (rule.action === "ban" && member.bannable) {
      await member.ban({ reason });
    } else {
      return;
    }

    await store.logProtection(client, guild, "ping_moderation_action", {
      actorId,
      targetId,
      channelId,
      details: `${rule.action} applied after ${count} protected pings. ${reason}`,
    });
  } catch (error) {
    console.error("[ping protection] moderation action failed:", error.message);
    await store.logProtection(client, guild, "ping_moderation_failed", {
      actorId,
      targetId,
      channelId,
      details: `${rule.action} failed: ${error.message}`.slice(0, 1000),
    }).catch(() => {});
  }
}

async function handleViolation(client, guild, member, actorId, targetId, messageId, channelId) {
  await records.recordPingOnce(guild.id, actorId, targetId, messageId, channelId);
  await evaluate(client, guild, member, actorId, targetId, channelId);
}

module.exports = { evaluate, handleViolation };
