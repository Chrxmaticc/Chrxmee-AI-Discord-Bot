const { PermissionFlagsBits } = require("discord.js");

function isManager(interaction) {
  return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ||
    interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
}

async function isConfiguredStaff(interaction) {
  const result = await interaction.client.pool.query(
    "SELECT staff_role_id FROM guild_settings WHERE guild_id = $1",
    [interaction.guildId]
  );
  const roleId = result.rows[0]?.staff_role_id;
  return Boolean(roleId && interaction.member?.roles?.cache?.has(String(roleId)));
}

async function canManageOrStaff(interaction) {
  return isManager(interaction) || isConfiguredStaff(interaction);
}

async function closeOpenShift(client, guildId, userId) {
  const connection = await client.pool.connect();
  try {
    await connection.query("BEGIN");
    const result = await connection.query(
      `UPDATE staff_shifts
       SET clock_out = NOW(),
           duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM (NOW() - clock_in))::BIGINT)
       WHERE guild_id = $1 AND user_id = $2 AND clock_out IS NULL
       RETURNING id`,
      [guildId, userId]
    );
    await connection.query(
      `UPDATE staff_profiles
       SET on_duty = FALSE, on_break = FALSE, break_started_at = NULL,
           activity_status = CASE WHEN activity_status = 'ACTIVE' THEN 'INACTIVE' ELSE activity_status END,
           updated_at = NOW()
       WHERE guild_id = $1 AND user_id = $2`,
      [guildId, userId]
    );
    await connection.query("COMMIT");
    return result.rowCount;
  } catch (error) {
    await connection.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

async function expireLeaveRequests(client, guildId) {
  await client.pool.query(
    `UPDATE loa_requests SET status = 'ENDED', updated_at = NOW()
     WHERE guild_id = $1 AND status IN ('PENDING', 'APPROVED') AND end_date <= NOW()`,
    [guildId]
  );
  await client.pool.query(
    `UPDATE staff_profiles p SET activity_status = 'ACTIVE', updated_at = NOW()
     WHERE p.guild_id = $1 AND p.activity_status = 'LOA'
       AND NOT EXISTS (
         SELECT 1 FROM loa_requests r
         WHERE r.guild_id = p.guild_id AND r.user_id = p.user_id
           AND r.type = 'LOA' AND r.status = 'APPROVED' AND r.end_date > NOW()
       )`,
    [guildId]
  );
}

module.exports = { isManager, isConfiguredStaff, canManageOrStaff, closeOpenShift, expireLeaveRequests };
