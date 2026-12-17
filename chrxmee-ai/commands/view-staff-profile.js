const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const { canManageOrStaff } = require("../cogs/protection/staff");

async function showProfile(interaction, target) {
  if (target.id !== interaction.user.id && !await canManageOrStaff(interaction)) {
    return interaction.reply({ content: "Staff members and managers can view staff profiles.", ephemeral: true });
  }
  const pool = interaction.client.pool;
  const [profile, points, shifts, infractions, promotions, reviews] = await Promise.all([
    pool.query("SELECT activity_status, on_duty, custom_intro FROM staff_profiles WHERE guild_id = $1 AND user_id = $2", [interaction.guildId, target.id]),
    pool.query("SELECT points FROM staff_points WHERE guild_id = $1 AND user_id = $2", [interaction.guildId, target.id]),
    pool.query("SELECT COALESCE(SUM(duration_seconds), 0)::bigint AS seconds FROM staff_shifts WHERE guild_id = $1 AND user_id = $2", [interaction.guildId, target.id]),
    pool.query("SELECT COUNT(*)::integer AS total FROM staff_infractions WHERE guild_id = $1 AND user_id = $2", [interaction.guildId, target.id]),
    pool.query("SELECT COUNT(*)::integer AS total FROM staff_promotions WHERE guild_id = $1 AND user_id = $2", [interaction.guildId, target.id]),
    pool.query("SELECT AVG(stars)::numeric(3,2) AS average, COUNT(*)::integer AS total FROM staff_reviews WHERE guild_id = $1 AND staff_user_id = $2", [interaction.guildId, target.id]),
  ]);
  const item = profile.rows[0];
  if (!item && !points.rows.length) return interaction.reply({ content: "No staff profile has been recorded for that user.", ephemeral: true });
  const totalHours = (Number(shifts.rows[0]?.seconds || 0) / 3600).toFixed(1);
  const rating = reviews.rows[0]?.total ? `${reviews.rows[0].average} / 5 (${reviews.rows[0].total})` : "No reviews";
  return interaction.reply({
    embeds: [new EmbedBuilder()
      .setColor(0x7c7ce0)
      .setTitle(`Staff profile · ${target.username}`)
      .setDescription(item?.custom_intro || "Staff activity summary")
      .addFields(
        { name: "Status", value: item?.activity_status || "ACTIVE", inline: true },
        { name: "Duty", value: item?.on_duty ? "On duty" : "Off duty", inline: true },
        { name: "Points", value: String(points.rows[0]?.points || 0), inline: true },
        { name: "Shift hours", value: totalHours, inline: true },
        { name: "Infractions", value: String(infractions.rows[0]?.total || 0), inline: true },
        { name: "Promotions", value: String(promotions.rows[0]?.total || 0), inline: true },
        { name: "Reviews", value: rating, inline: true },
      )],
    ephemeral: true,
  });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("view-staff-profile")
    .setDescription("View a staff member's profile and activity")
    .setDMPermission(false)
    .addUserOption((option) => option.setName("user").setDescription("Staff member (defaults to you)")),
  async execute(interaction) {
    const target = interaction.options.getUser("user") || interaction.user;
    return showProfile(interaction, target);
  },
  showProfile,
};
