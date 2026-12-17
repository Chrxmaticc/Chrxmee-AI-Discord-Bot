const store = require("./store");

const recentPings = new Map();
const MAX_RECENT_PINGS = 500;
const DUPLICATE_WINDOW_MS = 3000;

async function recordPingOnce(guildId, actorId, targetId, messageId, channelId) {
  const key = `${guildId}:${actorId}:${targetId}`;
  const now = Date.now();
  if ((recentPings.get(key) || 0) > now) return false;
  if (recentPings.size >= MAX_RECENT_PINGS && !recentPings.has(key)) {
    recentPings.delete(recentPings.keys().next().value);
  }
  recentPings.set(key, now + DUPLICATE_WINDOW_MS);
  await store.recordPing(guildId, actorId, targetId, messageId, channelId);
  return true;
}

async function countRecentPings(client, guildId, actorId, hours) {
  const windowHours = Math.max(1, Math.min(Number(hours) || 168, 24 * 30));
  const result = await client.pool.query(
    `SELECT COUNT(*)::integer AS count FROM ping_history
     WHERE guild_id = $1 AND actor_id = $2
       AND created_at >= NOW() - ($3::integer * INTERVAL '1 hour')`,
    [guildId, actorId, windowHours]
  );
  return result.rows[0]?.count || 0;
}

async function fetchPingHistory(client, guildId, userId, limit = 10) {
  const boundedLimit = Math.max(1, Math.min(Number(limit) || 10, 25));
  const result = await client.pool.query(
    `SELECT actor_id, target_id, channel_id, created_at
     FROM ping_history
     WHERE guild_id = $1 AND (actor_id = $2 OR target_id = $2)
     ORDER BY created_at DESC, id DESC
     LIMIT $3`,
    [guildId, userId, boundedLimit]
  );
  return result.rows;
}

async function fetchModerationHistory(client, guildId, userId, limit = 10) {
  const boundedLimit = Math.max(1, Math.min(Number(limit) || 10, 25));
  const result = await client.pool.query(
    `SELECT event_type, actor_id, target_id, channel_id, details, created_at
     FROM audit_logs
     WHERE guild_id = $1
       AND event_type = 'ping_moderation_action'
       AND (actor_id = $2 OR target_id = $2)
     ORDER BY created_at DESC, id DESC
     LIMIT $3`,
    [guildId, userId, boundedLimit]
  );
  return result.rows;
}

module.exports = {
  recordPingOnce,
  countRecentPings,
  fetchPingHistory,
  fetchModerationHistory,
};
