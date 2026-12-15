// events/ticketAutoClose.js
// Closes tickets that have had no activity for the guild's configured auto_close_hours.

const tickets = require("../cogs/tickets");

module.exports = {
  name: "ready",
  once: true,
  async execute(client) {
    setInterval(async () => {
      try {
        const pool = client.pool;
        if (!pool) return;

        await pool.query(`DELETE FROM ticket_pending WHERE created_at < NOW() - INTERVAL '1 hour'`).catch(() => {});

        const openTickets = await pool.query(`
          SELECT t.*
          FROM ticket_channels t
          JOIN ticket_settings s ON s.guild_id = t.guild_id
          WHERE t.status = 'open'
            AND t.last_activity < NOW() - (s.auto_close_hours || ' hours')::interval
        `);

        for (const ticket of openTickets.rows) {
          try {
            const guild = client.guilds.cache.get(String(ticket.guild_id));
            if (!guild) continue;
            const channel = guild.channels.cache.get(String(ticket.channel_id))
              || await guild.channels.fetch(String(ticket.channel_id)).catch(() => null);
            if (!channel) {
              await pool.query(
                `UPDATE ticket_channels SET status='closed', closed_at=NOW() WHERE channel_id=$1`,
                [String(ticket.channel_id)]
              ).catch(() => {});
              continue;
            }
            const settings = await tickets.getSettings(pool, ticket.guild_id);
            if (!settings) continue;
            await channel.send("this ticket has been inactive, so i am closing it now.").catch(() => {});
            await tickets.closeTicket(client, guild, channel, ticket, settings, {
              closedBy: null,
              reason: "auto-closed due to inactivity",
            });
          } catch (err) {
            console.error(`[tickets] auto-close ${ticket.channel_id} failed:`, err.message);
          }
        }
      } catch (err) {
        console.error("auto-close error:", err.message);
      }
    }, 60000);
  },
};
