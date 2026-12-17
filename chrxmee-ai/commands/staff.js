const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require("discord.js");
const {
  isManager,
  isConfiguredStaff,
  canManageOrStaff,
  expireLeaveRequests,
} = require("../cogs/protection/staff");
const store = require("../cogs/protection/store");

const reviewCooldowns = new Map();
const MAX_REVIEW_COOLDOWNS = 500;
const REVIEW_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function rememberReview(key, until) {
  if (reviewCooldowns.size >= MAX_REVIEW_COOLDOWNS && !reviewCooldowns.has(key)) {
    reviewCooldowns.delete(reviewCooldowns.keys().next().value);
  }
  reviewCooldowns.set(key, until);
}

async function getStaffRoleId(client, guildId) {
  const result = await client.pool.query(
    "SELECT staff_role_id FROM guild_settings WHERE guild_id = $1",
    [guildId]
  );
  return result.rows[0]?.staff_role_id || null;
}

async function canAssignRole(interaction, targetMember, role) {
  if (!role || role.id === interaction.guildId || role.name === "@everyone" || role.managed) {
    return { ok: false, message: "That role cannot be assigned." };
  }
  const botMember = interaction.guild.members.me;
  if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    return { ok: false, message: "I need **Manage Roles** to assign that role." };
  }
  if (role.position >= botMember.roles.highest.position) {
    return { ok: false, message: "I cannot assign a role at or above my highest role." };
  }
  if (interaction.guild.ownerId !== interaction.user.id) {
    const executorTop = interaction.member?.roles?.highest?.position ?? 0;
    const targetTop = targetMember.roles?.highest?.position ?? 0;
    if (role.position >= executorTop) {
      return { ok: false, message: "You cannot assign a role at or above your highest role." };
    }
    if (targetTop >= executorTop) {
      return { ok: false, message: "You cannot change roles for a member at or above your highest role." };
    }
  }
  return { ok: true };
}

async function showProfile(interaction, target) {
  const pool = interaction.client.pool;
  const targetMember = target.id === interaction.user.id
    ? interaction.member
    : await interaction.guild.members.fetch(target.id).catch(() => null);
  if (target.id !== interaction.user.id && !(await canManageOrStaff(interaction))) {
    return interaction.editReply({ content: "Staff profiles are only available to staff and server managers." });
  }
  const [profile, points, shifts, infractions, promotions, reviews] = await Promise.all([
    pool.query(
      "SELECT activity_status, on_duty, custom_intro FROM staff_profiles WHERE guild_id = $1 AND user_id = $2",
      [interaction.guildId, target.id]
    ),
    pool.query("SELECT points FROM staff_points WHERE guild_id = $1 AND user_id = $2", [interaction.guildId, target.id]),
    pool.query(
      "SELECT COALESCE(SUM(duration_seconds), 0)::bigint AS seconds FROM staff_shifts WHERE guild_id = $1 AND user_id = $2",
      [interaction.guildId, target.id]
    ),
    pool.query("SELECT COUNT(*)::integer AS total FROM staff_infractions WHERE guild_id = $1 AND user_id = $2", [interaction.guildId, target.id]),
    pool.query("SELECT COUNT(*)::integer AS total FROM staff_promotions WHERE guild_id = $1 AND user_id = $2", [interaction.guildId, target.id]),
    pool.query(
      "SELECT AVG(stars)::numeric(3,2) AS average, COUNT(*)::integer AS total FROM staff_reviews WHERE guild_id = $1 AND staff_user_id = $2",
      [interaction.guildId, target.id]
    ),
  ]);
  const item = profile.rows[0];
  if (!item && !points.rows[0] && target.id !== interaction.user.id) {
    return interaction.editReply({ content: "No staff profile is recorded for that user." });
  }
  const totalHours = (Number(shifts.rows[0]?.seconds || 0) / 3600).toFixed(1);
  const reviewRow = reviews.rows[0];
  const rating = reviewRow?.total
    ? `${Number(reviewRow.average).toFixed(2)} / 5 (${reviewRow.total})`
    : "No reviews";
  const intro = item?.custom_intro || "Staff activity summary";
  const embed = new EmbedBuilder()
    .setColor(0x7c7ce0)
    .setTitle(`Staff profile · ${target.username}`)
    .setDescription(String(intro).slice(0, 400))
    .addFields(
      { name: "Status", value: item?.activity_status || (targetMember ? "ACTIVE" : "Not staff"), inline: true },
      { name: "Duty", value: item?.on_duty ? "On duty" : "Off duty", inline: true },
      { name: "Points", value: String(points.rows[0]?.points || 0), inline: true },
      { name: "Shift hours", value: totalHours, inline: true },
      { name: "Infractions", value: String(infractions.rows[0]?.total || 0), inline: true },
      { name: "Promotions", value: String(promotions.rows[0]?.total || 0), inline: true },
      { name: "Reviews", value: rating, inline: true }
    );
  return interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

async function handlePoints(interaction, sub) {
  const pool = interaction.client.pool;
  const guildId = interaction.guildId;
  if (sub === "leaderboard") {
    const { rows } = await pool.query(
      `SELECT user_id, points FROM staff_points
       WHERE guild_id = $1 AND points > 0
       ORDER BY points DESC, updated_at ASC LIMIT 10`,
      [guildId]
    );
    const description = rows.length
      ? rows.map((row, index) => `**${index + 1}.** <@${row.user_id}> — **${row.points}**`).join("\n")
      : "No staff points have been earned yet.";
    return interaction.editReply({
      embeds: [new EmbedBuilder().setColor(0x7c7ce0).setTitle("Staff points leaderboard").setDescription(description)],
      allowedMentions: { parse: [] },
    });
  }
  if (!isManager(interaction)) {
    return interaction.editReply({ content: "You need **Manage Server** to manage staff points." });
  }
  if (sub === "configure") {
    const role = interaction.options.getRole("role");
    const msg = interaction.options.getInteger("points_per_msg");
    const mod = interaction.options.getInteger("points_per_mod");
    const cooldown = interaction.options.getInteger("cooldown");
    if (!role && msg === null && mod === null && cooldown === null) {
      return interaction.editReply({ content: "Provide at least one setting to update." });
    }
    await pool.query("INSERT INTO guild_settings (guild_id) VALUES ($1) ON CONFLICT (guild_id) DO NOTHING", [guildId]);
    const updates = [];
    const values = [guildId];
    for (const [column, value] of [
      ["staff_role_id", role?.id],
      ["points_per_msg", msg],
      ["points_per_mod", mod],
      ["staff_cooldown_sec", cooldown],
    ]) {
      if (value === undefined || value === null) continue;
      values.push(value);
      updates.push(`${column} = $${values.length}`);
    }
    await pool.query(`UPDATE guild_settings SET ${updates.join(", ")} WHERE guild_id = $1`, values);
    store.invalidateGuildSettings(guildId);
    return interaction.editReply({ content: "Staff points settings updated." });
  }
  const user = interaction.options.getUser("user");
  if (sub === "give") {
    const amount = interaction.options.getInteger("amount");
    await store.addStaffPoints(guildId, user.id, amount);
    return interaction.editReply({ content: `Added **${amount}** staff points to ${user.username}.` });
  }
  await pool.query(
    `INSERT INTO staff_points (guild_id, user_id, points) VALUES ($1, $2, 0)
     ON CONFLICT (guild_id, user_id) DO UPDATE SET points = 0, updated_at = NOW()`,
    [guildId, user.id]
  );
  return interaction.editReply({ content: `Reset ${user.username}'s staff points.` });
}

async function handleActivityCheck(interaction, sub) {
  if (!isManager(interaction)) {
    return interaction.editReply({ content: "Manage Server permission is required." });
  }
  const pool = interaction.client.pool;
  const guildId = interaction.guildId;
  if (sub === "end") {
    const active = await pool.query(
      "UPDATE activity_checks SET status = 'ENDED', updated_at = NOW() WHERE guild_id = $1 AND status = 'ACTIVE' RETURNING id, channel_id, message_id",
      [guildId]
    );
    if (!active.rowCount) return interaction.editReply({ content: "There is no active activity check." });
    const check = active.rows[0];
    if (check.message_id) {
      const channel = await interaction.guild.channels.fetch(String(check.channel_id)).catch(() => null);
      const message = channel?.isTextBased()
        ? await channel.messages.fetch(String(check.message_id)).catch(() => null)
        : null;
      await message?.edit({ components: [] }).catch(() => {});
    }
    return interaction.editReply({ content: "The active activity check has ended." });
  }
  await pool.query(
    "UPDATE activity_checks SET status = 'EXPIRED', updated_at = NOW() WHERE guild_id = $1 AND status = 'ACTIVE' AND end_time <= NOW()",
    [guildId]
  );
  const current = await pool.query(
    "SELECT id, channel_id, end_time FROM activity_checks WHERE guild_id = $1 AND status = 'ACTIVE' AND end_time > NOW() ORDER BY created_at DESC LIMIT 1",
    [guildId]
  );
  if (sub === "view") {
    if (!current.rowCount) return interaction.editReply({ content: "There is no active activity check." });
    const check = current.rows[0];
    const count = await pool.query(
      "SELECT COUNT(*)::integer AS total FROM activity_check_responses WHERE activity_check_id = $1",
      [check.id]
    );
    return interaction.editReply({
      embeds: [new EmbedBuilder().setColor(0x3b82f6).setTitle("Active staff activity check")
        .setDescription(
          `Channel: <#${check.channel_id}>\nEnds: <t:${Math.floor(new Date(check.end_time).getTime() / 1000)}:R>\nResponses: ${count.rows[0].total}`
        )],
      allowedMentions: { parse: [] },
    });
  }
  if (current.rowCount) return interaction.editReply({ content: "An activity check is already active." });
  const channel = interaction.options.getChannel("channel") || interaction.channel;
  if (!channel?.isTextBased() || !channel.messages || channel.guildId !== guildId) {
    return interaction.editReply({ content: "Choose a text channel in this server for the activity check." });
  }
  const role = interaction.options.getRole("role");
  const hours = interaction.options.getInteger("hours") || 24;
  let inserted;
  try {
    inserted = await pool.query(
      `INSERT INTO activity_checks (guild_id, channel_id, end_time, target_roles, initiator_id)
       VALUES ($1, $2, NOW() + ($3::integer * INTERVAL '1 hour'), $4::jsonb, $5)
       RETURNING id, end_time`,
      [guildId, channel.id, hours, JSON.stringify(role ? [role.id] : []), interaction.user.id]
    );
  } catch (error) {
    if (error.code === "23505") return interaction.editReply({ content: "An activity check was started at the same time; view the active check instead." });
    throw error;
  }
  const check = inserted.rows[0];
  const message = await channel.send({
    embeds: [new EmbedBuilder().setColor(0x3b82f6).setTitle("Staff activity check")
      .setDescription(
        `${role ? `<@&${role.id}>` : "Staff"}, please confirm you are active by responding below.\nThis check ends <t:${Math.floor(new Date(check.end_time).getTime() / 1000)}:R>.`
      )],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`staff-activity:respond:${check.id}`).setLabel("I am active").setStyle(ButtonStyle.Success)
    )],
    allowedMentions: { parse: [], roles: role ? [role.id] : [] },
  });
  await pool.query("UPDATE activity_checks SET message_id = $2 WHERE id = $1", [check.id, message.id]);
  return interaction.editReply({ content: `Activity check #${check.id} posted in ${channel}.` });
}

async function handleLoa(interaction, sub) {
  const pool = interaction.client.pool;
  const guildId = interaction.guildId;
  await expireLeaveRequests(interaction.client, guildId);

  if (sub === "request") {
    if (!(await isConfiguredStaff(interaction))) {
      return interaction.editReply({ content: "You need the configured staff role to request leave." });
    }
    const channel = interaction.channel;
    if (!channel?.isTextBased() || typeof channel.send !== "function" || channel.guildId !== guildId) {
      return interaction.editReply({ content: "Leave requests need to be used in a server text channel." });
    }
    const active = await pool.query(
      `SELECT id FROM loa_requests WHERE guild_id = $1 AND user_id = $2
       AND status IN ('PENDING', 'APPROVED') AND end_date > NOW() LIMIT 1`,
      [guildId, interaction.user.id]
    );
    if (active.rowCount) return interaction.editReply({ content: "You already have an active or pending leave request." });
    const days = interaction.options.getInteger("days");
    const reason = interaction.options.getString("reason").trim().slice(0, 1000);
    if (!reason) return interaction.editReply({ content: "Add a reason for your leave request." });
    const result = await pool.query(
      `INSERT INTO loa_requests (guild_id, user_id, type, reason, start_date, end_date)
       VALUES ($1, $2, 'LOA', $3, NOW(), NOW() + ($4::integer * INTERVAL '1 day'))
       RETURNING id, end_date`,
      [guildId, interaction.user.id, reason, days]
    );
    const request = result.rows[0];
    const embed = new EmbedBuilder()
      .setColor(0xeab308)
      .setTitle(`Leave request #${request.id}`)
      .setDescription(
        `<@${interaction.user.id}> requested ${days} day(s) of leave.\n**Reason:** ${reason}\n**Ends:** <t:${Math.floor(new Date(request.end_date).getTime() / 1000)}:F>`
      )
      .setFooter({ text: `Requester ID: ${interaction.user.id}` });
    await channel.send({
      embeds: [embed],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`staff-loa:approve:${request.id}`).setLabel("Approve").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`staff-loa:deny:${request.id}`).setLabel("Deny").setStyle(ButtonStyle.Danger)
      )],
      allowedMentions: { parse: [], users: [interaction.user.id] },
    }).catch((error) => console.error("[staff] failed to post leave request card:", error.message));
    return interaction.editReply({ content: "Your leave request was submitted for manager review." });
  }

  if (sub === "list") {
    if (!isManager(interaction)) return interaction.editReply({ content: "Manage Server permission is required." });
    const result = await pool.query(
      `SELECT id, user_id, reason, end_date FROM loa_requests
       WHERE guild_id = $1 AND status = 'PENDING' ORDER BY created_at ASC LIMIT 20`,
      [guildId]
    );
    const body = result.rows.length
      ? result.rows.map((row) => `**#${row.id}** · <@${row.user_id}> · ends <t:${Math.floor(new Date(row.end_date).getTime() / 1000)}:R>\n${String(row.reason).slice(0, 300)}`).join("\n\n")
      : "No pending leave requests.";
    return interaction.editReply({
      embeds: [new EmbedBuilder().setColor(0x7c7ce0).setTitle("Pending leave requests").setDescription(body.slice(0, 4000))],
      allowedMentions: { parse: [] },
    });
  }

  const user = interaction.options.getUser("user") || interaction.user;
  if (user.id !== interaction.user.id && !isManager(interaction)) {
    return interaction.editReply({ content: "Only managers can view another staff member's status." });
  }
  const result = await pool.query(
    `SELECT id, reason, start_date, end_date, status, rejection_reason
     FROM loa_requests WHERE guild_id = $1 AND user_id = $2 AND type = 'LOA'
       AND status IN ('PENDING', 'APPROVED')
     ORDER BY created_at DESC LIMIT 1`,
    [guildId, user.id]
  );
  const request = result.rows[0];
  if (!request) return interaction.editReply({ content: "No active leave request was found." });
  return interaction.editReply({
    embeds: [new EmbedBuilder()
      .setColor(request.status === "APPROVED" ? 0x22c55e : 0xeab308)
      .setTitle(`Leave status · ${user.username}`)
      .addFields(
        { name: "Status", value: request.status, inline: true },
        { name: "Ends", value: `<t:${Math.floor(new Date(request.end_date).getTime() / 1000)}:F>`, inline: true },
        { name: "Reason", value: String(request.reason).slice(0, 1000) },
        ...(request.rejection_reason
          ? [{ name: "Decision note", value: String(request.rejection_reason).slice(0, 1000) }]
          : []),
      )],
    allowedMentions: { parse: [] },
  });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("staff")
    .setDescription("manage staff profiles, duty, points, leaves, reviews and records")
    .setDMPermission(false)
    .addSubcommand((sub) => sub.setName("profile").setDescription("view a staff profile")
      .addUserOption((option) => option.setName("user").setDescription("staff member (defaults to you)")))
    .addSubcommand((sub) => sub.setName("duty").setDescription("clock in or out of your staff shift"))
    .addSubcommand((sub) => sub.setName("status").setDescription("set a staff member's activity status")
      .addUserOption((option) => option.setName("user").setDescription("staff member").setRequired(true))
      .addStringOption((option) => option.setName("status").setDescription("activity status").setRequired(true)
        .addChoices(
          { name: "Active", value: "ACTIVE" },
          { name: "On leave", value: "LOA" },
          { name: "Suspended", value: "SUSPENDED" },
        )))
    .addSubcommand((sub) => sub.setName("infraction").setDescription("record a staff infraction")
      .addUserOption((option) => option.setName("user").setDescription("staff member").setRequired(true))
      .addStringOption((option) => option.setName("type").setDescription("infraction type").setRequired(true)
        .addChoices(
          { name: "Warning", value: "warning" },
          { name: "Reprimand", value: "reprimand" },
          { name: "Suspension", value: "suspension" },
        ))
      .addStringOption((option) => option.setName("reason").setDescription("reason").setRequired(true).setMaxLength(500)))
    .addSubcommand((sub) => sub.setName("promote").setDescription("add a role to a staff member and record the promotion")
      .addUserOption((option) => option.setName("user").setDescription("staff member").setRequired(true))
      .addRoleOption((option) => option.setName("role").setDescription("role to add").setRequired(true))
      .addStringOption((option) => option.setName("reason").setDescription("promotion reason").setMaxLength(500)))
    .addSubcommand((sub) => sub.setName("review").setDescription("leave a review for a staff member")
      .addUserOption((option) => option.setName("user").setDescription("staff member").setRequired(true))
      .addIntegerOption((option) => option.setName("stars").setDescription("rating from 1 to 5").setRequired(true).setMinValue(1).setMaxValue(5))
      .addStringOption((option) => option.setName("comment").setDescription("review").setRequired(true).setMaxLength(1000)))
    .addSubcommandGroup((group) => group.setName("points").setDescription("manage staff activity points")
      .addSubcommand((sub) => sub.setName("leaderboard").setDescription("show the staff points leaderboard"))
      .addSubcommand((sub) => sub.setName("give").setDescription("give points to a staff member")
        .addUserOption((option) => option.setName("user").setDescription("staff member").setRequired(true))
        .addIntegerOption((option) => option.setName("amount").setDescription("points to add").setRequired(true).setMinValue(1).setMaxValue(100000)))
      .addSubcommand((sub) => sub.setName("reset").setDescription("reset a staff member's points")
        .addUserOption((option) => option.setName("user").setDescription("staff member").setRequired(true)))
      .addSubcommand((sub) => sub.setName("configure").setDescription("configure staff points")
        .addRoleOption((option) => option.setName("role").setDescription("staff role"))
        .addIntegerOption((option) => option.setName("points_per_msg").setDescription("points per eligible message").setMinValue(0).setMaxValue(100))
        .addIntegerOption((option) => option.setName("points_per_mod").setDescription("points per moderation action").setMinValue(0).setMaxValue(100))
        .addIntegerOption((option) => option.setName("cooldown").setDescription("message award cooldown in seconds").setMinValue(0).setMaxValue(86400))))
    .addSubcommandGroup((group) => group.setName("activity-check").setDescription("manage staff activity checks")
      .addSubcommand((sub) => sub.setName("start").setDescription("start a staff activity check")
        .addChannelOption((option) => option.setName("channel").setDescription("channel to post in"))
        .addIntegerOption((option) => option.setName("hours").setDescription("response time in hours").setMinValue(1).setMaxValue(168))
        .addRoleOption((option) => option.setName("role").setDescription("role required to respond")))
      .addSubcommand((sub) => sub.setName("view").setDescription("view the active activity check"))
      .addSubcommand((sub) => sub.setName("end").setDescription("end the active activity check")))
    .addSubcommandGroup((group) => group.setName("loa").setDescription("request or manage staff leave of absence")
      .addSubcommand((sub) => sub.setName("request").setDescription("request a leave of absence")
        .addIntegerOption((option) => option.setName("days").setDescription("leave duration in days").setRequired(true).setMinValue(1).setMaxValue(90))
        .addStringOption((option) => option.setName("reason").setDescription("reason for the request").setRequired(true).setMaxLength(1000)))
      .addSubcommand((sub) => sub.setName("view").setDescription("view your active leave request")
        .addUserOption((option) => option.setName("user").setDescription("staff member (managers only)")))
      .addSubcommand((sub) => sub.setName("list").setDescription("list pending leave requests"))),

  async execute(interaction) {
    const pool = interaction.client.pool;
    const guildId = interaction.guildId;
    if (!guildId || !pool) {
      return interaction.reply({ content: "This command only works in a server.", flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    const group = interaction.options.getSubcommandGroup(false);
    const subcommand = interaction.options.getSubcommand();
    const isPublicLeaderboard = group === "points" && subcommand === "leaderboard";
    try {
      await interaction.deferReply(isPublicLeaderboard ? {} : { flags: MessageFlags.Ephemeral });
    } catch {
      return;
    }

    try {
      if (group === "points") return await handlePoints(interaction, subcommand);
      if (group === "activity-check") return await handleActivityCheck(interaction, subcommand);
      if (group === "loa") return await handleLoa(interaction, subcommand);

      if (subcommand === "profile") {
        const target = interaction.options.getUser("user") || interaction.user;
        return await showProfile(interaction, target);
      }

      if (subcommand === "duty") {
        if (!(await isConfiguredStaff(interaction))) {
          return interaction.editReply({ content: "You need the configured staff role to manage shifts." });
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
              `UPDATE staff_profiles
               SET on_duty = TRUE, on_break = FALSE, break_started_at = NULL, last_clock_in = NOW(), updated_at = NOW()
               WHERE guild_id = $1 AND user_id = $2`,
              [guildId, interaction.user.id]
            );
            await connection.query(
              "INSERT INTO staff_shifts (guild_id, user_id) VALUES ($1, $2)",
              [guildId, interaction.user.id]
            );
          } else {
            await connection.query(
              `UPDATE staff_shifts SET clock_out = NOW(),
               duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM (NOW() - clock_in))::BIGINT)
               WHERE guild_id = $1 AND user_id = $2 AND clock_out IS NULL`,
              [guildId, interaction.user.id]
            );
            await connection.query(
              `UPDATE staff_profiles
               SET on_duty = FALSE, on_break = FALSE, break_started_at = NULL, updated_at = NOW()
               WHERE guild_id = $1 AND user_id = $2`,
              [guildId, interaction.user.id]
            );
          }
          await connection.query("COMMIT");
          return interaction.editReply({ content: clockingIn ? "You are now clocked in." : "You are now clocked out." });
        } catch (error) {
          await connection.query("ROLLBACK").catch(() => {});
          throw error;
        } finally {
          connection.release();
        }
      }

      if (subcommand === "review") {
        const user = interaction.options.getUser("user");
        if (user.id === interaction.user.id) {
          return interaction.editReply({ content: "You cannot review yourself." });
        }
        const staffRoleId = await getStaffRoleId(interaction.client, guildId);
        if (!staffRoleId) {
          return interaction.editReply({ content: "A staff role is not configured in this server." });
        }
        const targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
        if (!targetMember?.roles.cache.has(String(staffRoleId))) {
          return interaction.editReply({ content: "Reviews can only be submitted for a configured staff member." });
        }
        const comment = interaction.options.getString("comment").trim().slice(0, 1000);
        if (!comment) return interaction.editReply({ content: "Write a review comment first." });
        const cooldownKey = `${guildId}:${interaction.user.id}:${user.id}`;
        const now = Date.now();
        const nextAllowed = reviewCooldowns.get(cooldownKey) || 0;
        if (nextAllowed > now) {
          return interaction.editReply({
            content: `You already reviewed this staff member recently. Try again <t:${Math.ceil(nextAllowed / 1000)}:R>.`,
          });
        }
        await pool.query(
          "INSERT INTO staff_reviews (guild_id, staff_user_id, reviewer_id, stars, comment) VALUES ($1, $2, $3, $4, $5)",
          [guildId, user.id, interaction.user.id, interaction.options.getInteger("stars"), comment]
        );
        rememberReview(cooldownKey, now + REVIEW_COOLDOWN_MS);
        return interaction.editReply({ content: `Your review for ${user.username} has been recorded.` });
      }

      if (!isManager(interaction)) {
        return interaction.editReply({ content: "You need **Manage Server** to manage staff records." });
      }

      const user = interaction.options.getUser("user");
      if (subcommand === "status") {
        const status = interaction.options.getString("status");
        await pool.query(
          `INSERT INTO staff_profiles (guild_id, user_id, activity_status) VALUES ($1, $2, $3)
           ON CONFLICT (guild_id, user_id) DO UPDATE SET activity_status = $3, updated_at = NOW()`,
          [guildId, user.id, status]
        );
        return interaction.editReply({ content: `${user.username}'s staff status is now **${status}**.` });
      }
      if (subcommand === "infraction") {
        const type = interaction.options.getString("type");
        const reason = interaction.options.getString("reason").trim().slice(0, 500);
        if (!reason) return interaction.editReply({ content: "Add a reason for the infraction." });
        await pool.query(
          "INSERT INTO staff_infractions (guild_id, user_id, issuer_id, infraction_type, reason) VALUES ($1, $2, $3, $4, $5)",
          [guildId, user.id, interaction.user.id, type, reason]
        );
        if (type === "suspension") {
          await pool.query(
            `INSERT INTO staff_profiles (guild_id, user_id, activity_status) VALUES ($1, $2, 'SUSPENDED')
             ON CONFLICT (guild_id, user_id) DO UPDATE SET activity_status = 'SUSPENDED', updated_at = NOW()`,
            [guildId, user.id]
          );
        }
        return interaction.editReply({ content: `Recorded a **${type}** for ${user.username}.` });
      }
      if (subcommand === "promote") {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
          return interaction.editReply({ content: "You need **Manage Roles** to promote a staff member." });
        }
        const role = interaction.options.getRole("role");
        const member = await interaction.guild.members.fetch(user.id).catch(() => null);
        if (!member) return interaction.editReply({ content: "That member is no longer in this server." });
        const check = await canAssignRole(interaction, member, role);
        if (!check.ok) return interaction.editReply({ content: check.message });
        if (member.roles.cache.has(role.id)) {
          return interaction.editReply({ content: `${user.username} already has ${role.name}.` });
        }
        const reason = (interaction.options.getString("reason") || "Staff promotion").trim().slice(0, 500) || "Staff promotion";
        try {
          await member.roles.add(role, reason);
        } catch (error) {
          return interaction.editReply({ content: `I could not assign that role: ${error.message}` });
        }
        await pool.query(
          "INSERT INTO staff_promotions (guild_id, user_id, issuer_id, role_id, reason) VALUES ($1, $2, $3, $4, $5)",
          [guildId, user.id, interaction.user.id, role.id, reason]
        );
        return interaction.editReply({ content: `Promoted ${user.username} with ${role.name}.` });
      }
    } catch (error) {
      console.error("[staff] command failed:", error.message);
      return interaction.editReply({ content: "Something went wrong while handling that staff action." }).catch(() => {});
    }
  },
};
