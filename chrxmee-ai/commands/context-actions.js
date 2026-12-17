const {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} = require("discord.js");
const { isManager } = require("../cogs/protection/staff");

async function submitInfraction(interaction, targetId) {
  if (!isManager(interaction)) {
    return interaction.reply({ content: "Manage Server permission is required.", ephemeral: true });
  }
  const member = await interaction.guild.members.fetch(targetId).catch(() => null);
  if (!member) return interaction.reply({ content: "That member is no longer in this server.", ephemeral: true });
  const type = interaction.fields.getTextInputValue("type").trim().slice(0, 100);
  const reason = interaction.fields.getTextInputValue("reason").trim().slice(0, 500);
  if (!type || !reason) return interaction.reply({ content: "Infraction type and reason are required.", ephemeral: true });
  await interaction.client.pool.query(
    "INSERT INTO staff_infractions (guild_id, user_id, issuer_id, infraction_type, reason) VALUES ($1, $2, $3, $4, $5)",
    [interaction.guildId, targetId, interaction.user.id, type, reason]
  );
  return interaction.reply({ content: `Recorded a ${type} for <@${targetId}>.`, ephemeral: true });
}

function infractionModal(userId) {
  return new ModalBuilder()
    .setCustomId(`staff-context-infraction:${userId}`)
    .setTitle("Issue staff infraction")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("type").setLabel("Infraction type").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("reason").setLabel("Reason").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500)
      )
    );
}

module.exports = { submitInfraction, infractionModal, MessageFlags };
