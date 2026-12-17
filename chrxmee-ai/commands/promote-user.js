const { SlashCommandBuilder, PermissionFlagsBits } = require("discord.js");
const { isManager } = require("../cogs/protection/staff");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("promote-user")
    .setDescription("Assign a role and record a staff promotion")
    .setDMPermission(false)
    .addUserOption((option) => option.setName("user").setDescription("Staff member").setRequired(true))
    .addRoleOption((option) => option.setName("role").setDescription("Role to assign").setRequired(true))
    .addStringOption((option) => option.setName("reason").setDescription("Promotion reason").setMaxLength(500)),
  async execute(interaction) {
    if (!isManager(interaction) || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageRoles)) {
      return interaction.reply({ content: "Manage Server and Manage Roles permissions are required.", ephemeral: true });
    }
    const user = interaction.options.getUser("user");
    const role = interaction.options.getRole("role");
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);
    const botMember = interaction.guild.members.me;
    if (!member) return interaction.reply({ content: "That member is no longer in this server.", ephemeral: true });
    if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles) || role.position >= botMember.roles.highest.position) {
      return interaction.reply({ content: "I cannot assign that role because of my permissions or role hierarchy.", ephemeral: true });
    }
    const reason = interaction.options.getString("reason") || "Staff promotion";
    await member.roles.add(role, reason);
    await interaction.client.pool.query(
      "INSERT INTO staff_promotions (guild_id, user_id, issuer_id, role_id, reason) VALUES ($1, $2, $3, $4, $5)",
      [interaction.guildId, user.id, interaction.user.id, role.id, reason]
    );
    return interaction.reply({ content: `Promoted ${user} with ${role}.`, ephemeral: true });
  },
};
