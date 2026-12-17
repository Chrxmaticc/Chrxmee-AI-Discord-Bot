const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const { isConfiguredStaff } = require("../cogs/protection/staff");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("duty")
    .setDescription("Clock in or out and view staff shifts")
    .setDMPermission(false)
    .addSubcommand((sub) => sub.setName("clock-in").setDescription("Start a staff shift"))
    .addSubcommand((sub) => sub.setName("clock-out").setDescription("End your active staff shift"))
    .addSubcommand((sub) => sub.setName("status").setDescription("View your current duty status")),
  async execute(interaction) {
    if (!await isConfiguredStaff(interaction)) {
      return interaction.reply({ content: "You need the configured staff role to use duty tracking.", ephemeral: true });
    }
    const { pool } = interaction.client;
    const userId = interaction.user.id;
    const guildId = interaction.guildId;
    const action = interaction.options.getSubcommand();
    if (action === "status") {
      const result = await pool.query(
        `SELECT p.on_duty, p.last_clock_in,
                s.clock_in, COALESCE(s.duration_seconds, 0) AS duration_seconds
         FROM staff_profiles p
         LEFT JOIN staff_shifts s ON s.guild_id = p.guild_id AND s.user_id = p.user_id AND s.clock_out IS NULL
         WHERE p.guild_id = $1 AND p.user_id = $2`,
        [guildId, userId]
      );
      const shift = result.rows[0];
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setColor(shift?.on_duty ? 0x22c55e : 0x64748b)
          .setTitle("Your staff duty status")
          .setDescription(shift?.on_duty
            ? `Clocked in since <t:${Math.floor(new Date(shift.clock_in || shift.last_clock_in).getTime() / 1000)}:R>.`
            : "You are currently clocked out.")],
        ephemeral: true,
      });
    }

    const connection = await pool.connect();
    try {
      await connection.query("BEGIN");
      await connection.query(
        "INSERT INTO staff_profiles (guild_id, user_id) VALUES ($1, $2) ON CONFLICT (guild_id, user_id) DO NOTHING",
        [guildId, userId]
      );
      const profile = await connection.query(
        "SELECT on_duty FROM staff_profiles WHERE guild_id = $1 AND user_id = $2 FOR UPDATE",
        [guildId, userId]
      );
      const clockingIn = action === "clock-in";
      if (Boolean(profile.rows[0]?.on_duty) === clockingIn) {
        await connection.query("ROLLBACK");
        return interaction.reply({
          content: clockingIn ? "You are already clocked in." : "You do not have an active shift.",
          ephemeral: true,
        });
      }
      if (clockingIn) {
        await connection.query(
          "UPDATE staff_profiles SET on_duty = TRUE, on_break = FALSE, last_clock_in = NOW(), updated_at = NOW() WHERE guild_id = $1 AND user_id = $2",
          [guildId, userId]
        );
        await connection.query("INSERT INTO staff_shifts (guild_id, user_id) VALUES ($1, $2)", [guildId, userId]);
      } else {
        await connection.query(
          `UPDATE staff_shifts SET clock_out = NOW(),
           duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM (NOW() - clock_in))::BIGINT)
           WHERE guild_id = $1 AND user_id = $2 AND clock_out IS NULL`,
          [guildId, userId]
        );
        await connection.query(
          "UPDATE staff_profiles SET on_duty = FALSE, on_break = FALSE, break_started_at = NULL, updated_at = NOW() WHERE guild_id = $1 AND user_id = $2",
          [guildId, userId]
        );
      }
      await connection.query("COMMIT");
      return interaction.reply({ content: clockingIn ? "Your staff shift has started." : "Your staff shift has ended.", ephemeral: true });
    } catch (error) {
      await connection.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
  },
};
