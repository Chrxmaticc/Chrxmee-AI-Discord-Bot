const {
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require("discord.js");

function isManager(interaction) {
  return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("staff")
    .setDescription("Manage staff profiles, shifts, and records")
    .setDMPermission(false)
    .addSubcommand((sub) => sub.setName("profile").setDescription("View a staff profile")
      .addUserOption((option) => option.setName("user").setDescription("Staff member")))
    .addSubcommand((sub) => sub.setName("duty").setDescription("Clock in or out of your staff shift"))
    .addSubcommand((sub) => sub.setName("status").setDescription("Set a staff member's activity status")
      .addUserOption((option) => option.setName("user").setDescription("Staff member").setRequired(true))
      .addStringOption((option) => option.setName("status").setDescription("Activity status").setRequired(true)
        .addChoices(
          { name: "Active", value: "ACTIVE" },
          { name: "On leave", value: "LOA" },
          { name: "Suspended", value: "SUSPENDED" },
        )))
    .addSubcommand((sub) => sub.setName("infraction").setDescription("Record a staff infraction")
      .addUserOption((option) => option.setName("user").setDescription("Staff member").setRequired(true))
      .addStringOption((option) => option.setName("type").setDescription("Infraction type").setRequired(true)
        .addChoices(
          { name: "Warning", value: "warning" },
          { name: "Reprimand", value: "reprimand" },
          { name: "Suspension", value: "suspension" },
        ))
      .addStringOption((option) => option.setName("reason").setDescription("Reason").setRequired(true).setMaxLength(500)))
    .addSubcommand((sub) => sub.setName("promote").setDescription("Add a role to a staff member and record the promotion")
      .addUserOption((option) => option.setName("user").setDescription("Staff member").setRequired(true))
      .addRoleOption((option) => option.setName("role").setDescription("Role to add").setRequired(true))
      .addStringOption((option) => option.setName("reason").setDescription("Reason").setMaxLength(500)))
    .addSubcommand((sub) => sub.setName("review").setDescription("Leave a review for a staff member")
      .addUserOption((option) => option.setName("user").setDescription("Staff member").setRequired(true))
      .addIntegerOption((option) => option.setName("stars").setDescription("Rating from 1 to 5").setRequired(true).setMinValue(1).setMaxValue(5))
      .addStringOption((option) => option.setName("comment").setDescription("Review").setRequired(true).setMaxLength(1000))),
  async execute(interaction) {
    const subcommand = interaction.options.getSubcommand();
    const pool = interaction.client.pool;
    const guildId = interaction.guildId;

    if (subcommand === "duty") {
      await interaction.deferReply({ ephemeral: true });
      const settings = await pool.query("SELECT staff_role_id FROM guild_settings WHERE guild_id = $1", [guildId]);
      const staffRoleId = settings.rows[0]?.staff_role_id;
      if (!staffRoleId || !interaction.member.roles.cache.has(String(staffRoleId))) {
        return interaction.editReply("You need the configured staff role to manage shifts.");
      }
      const connection = await pool.connect();
      try {
        await connection.query("BEGIN");
        await connection.query(
          "INSERT INTO staff_profiles (guild_id, user_id) VALUES ($1, $2) ON CONFLICT (guild_id, user_id) DO NOTHING",
          [guildId, interaction.user.id]
        );
        const profile = await connection.query(
          "SELECT on_duty FROM staff_profiles WHERE guild_id = $1 AND user_id = $2 FOR UPDATE",
          [guildId, interaction.user.id]
        );
        const clockingIn = !profile.rows[0].on_duty;
        if (clockingIn) {
          await connection.query(
            "UPDATE staff_profiles SET on_duty = TRUE, last_clock_in = NOW(), updated_at = NOW() WHERE guild_id = $1 AND user_id = $2",
            [guildId, interaction.user.id]
          );
          await connection.query(
            "INSERT INTO staff_shifts (guild_id, user_id) VALUES ($1, $2)",
            [guildId, interaction.user.id]
          );
        } else {
          await connection.query(
            "UPDATE staff_profiles SET on_duty = FALSE, updated_at = NOW() WHERE guild_id = $1 AND user_id = $2",
            [guildId, interaction.user.id]
          );
          await connection.query(
            `UPDATE staff_shifts SET clock_out = NOW(),
             duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM (NOW() - clock_in))::BIGINT)
             WHERE guild_id = $1 AND user_id = $2 AND clock_out IS NULL`,
            [guildId, interaction.user.id]
          );
        }
        await connection.query("COMMIT");
        return interaction.editReply(clockingIn ? "You are now clocked in." : "You are now clocked out.");
      } catch (error) {
        await connection.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        connection.release();
      }
    }

    const user = interaction.options.getUser("user") || interaction.user;
    if (subcommand === "profile") {
      const guildSettings = await pool.query(
        "SELECT staff_role_id FROM guild_settings WHERE guild_id = $1",
        [guildId]
      );
      const staffRoleId = guildSettings.rows[0]?.staff_role_id;
      const targetMember = user.id === interaction.user.id
        ? interaction.member
        : await interaction.guild.members.fetch(user.id).catch(() => null);
      const isStaff = staffRoleId && targetMember?.roles.cache.has(String(staffRoleId));
      if (!isManager(interaction) && !isStaff) {
        return interaction.reply({ content: "Staff profiles are only available to staff and server managers.", ephemeral: true });
      }
      const [profile, points, shifts, records] = await Promise.all([
        pool.query("SELECT activity_status, on_duty, custom_intro FROM staff_profiles WHERE guild_id = $1 AND user_id = $2", [guildId, user.id]),
        pool.query("SELECT points FROM staff_points WHERE guild_id = $1 AND user_id = $2", [guildId, user.id]),
        pool.query("SELECT COALESCE(SUM(duration_seconds), 0) AS seconds FROM staff_shifts WHERE guild_id = $1 AND user_id = $2", [guildId, user.id]),
        pool.query("SELECT COUNT(*) AS count FROM staff_infractions WHERE guild_id = $1 AND user_id = $2", [guildId, user.id]),
      ]);
      const item = profile.rows[0];
      if (!item && !points.rows[0]) return interaction.reply({ content: "No staff profile is recorded for that user.", ephemeral: true });
      const hours = (Number(shifts.rows[0]?.seconds || 0) / 3600).toFixed(1);
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setColor(0x7c7ce0)
          .setTitle(`Staff profile · ${user.username}`)
          .setDescription(item?.custom_intro || "Staff activity summary")
          .addFields(
            { name: "Status", value: item?.activity_status || "ACTIVE", inline: true },
            { name: "Duty", value: item?.on_duty ? "On duty" : "Off duty", inline: true },
            { name: "Points", value: String(points.rows[0]?.points || 0), inline: true },
            { name: "Completed shift time", value: `${hours} hours`, inline: true },
            { name: "Infractions", value: String(records.rows[0]?.count || 0), inline: true },
          )],
        ephemeral: true,
      });
    }

    if (subcommand === "review") {
      const guildSettings = await pool.query(
        "SELECT staff_role_id FROM guild_settings WHERE guild_id = $1",
        [guildId]
      );
      const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!guildSettings.rows[0]?.staff_role_id ||
          !targetMember?.roles.cache.has(String(guildSettings.rows[0].staff_role_id))) {
        return interaction.reply({ content: "Reviews can only be submitted for a configured staff member.", ephemeral: true });
      }
      await pool.query(
        "INSERT INTO staff_reviews (guild_id, staff_user_id, reviewer_id, stars, comment) VALUES ($1, $2, $3, $4, $5)",
        [guildId, user.id, interaction.user.id, interaction.options.getInteger("stars"), interaction.options.getString("comment")]
      );
      return interaction.reply({ content: `Your review for ${user} has been recorded.`, ephemeral: true });
    }

    if (!isManager(interaction)) {
      return interaction.reply({ content: "You need **Manage Server** to manage staff records.", ephemeral: true });
    }

    if (subcommand === "status") {
      const status = interaction.options.getString("status");
      await pool.query(
        "INSERT INTO staff_profiles (guild_id, user_id, activity_status) VALUES ($1, $2, $3) ON CONFLICT (guild_id, user_id) DO UPDATE SET activity_status = $3, updated_at = NOW()",
        [guildId, user.id, status]
      );
      return interaction.reply({ content: `${user}'s staff status is now **${status}**.`, ephemeral: true });
    }
    if (subcommand === "infraction") {
      const type = interaction.options.getString("type");
      await pool.query(
        "INSERT INTO staff_infractions (guild_id, user_id, issuer_id, infraction_type, reason) VALUES ($1, $2, $3, $4, $5)",
        [guildId, user.id, interaction.user.id, type, interaction.options.getString("reason")]
      );
      if (type === "suspension") {
        await pool.query(
          "INSERT INTO staff_profiles (guild_id, user_id, activity_status) VALUES ($1, $2, 'SUSPENDED') ON CONFLICT (guild_id, user_id) DO UPDATE SET activity_status = 'SUSPENDED', updated_at = NOW()",
          [guildId, user.id]
        );
      }
      return interaction.reply({ content: `Recorded a **${type}** for ${user}.`, ephemeral: true });
    }
    if (subcommand === "promote") {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
        return interaction.reply({ content: "You need **Manage Roles** to promote a staff member.", ephemeral: true });
      }
      const role = interaction.options.getRole("role");
      const member = await interaction.guild.members.fetch(user.id);
      if (role.position >= interaction.guild.members.me.roles.highest.position) {
        return interaction.reply({ content: "I cannot assign a role at or above my highest role.", ephemeral: true });
      }
      await member.roles.add(role, interaction.options.getString("reason") || "Staff promotion");
      await pool.query(
        "INSERT INTO staff_promotions (guild_id, user_id, issuer_id, role_id, reason) VALUES ($1, $2, $3, $4, $5)",
        [guildId, user.id, interaction.user.id, role.id, interaction.options.getString("reason") || ""]
      );
      return interaction.reply({ content: `Promoted ${user} with ${role}.`, ephemeral: true });
    }
  },
};
