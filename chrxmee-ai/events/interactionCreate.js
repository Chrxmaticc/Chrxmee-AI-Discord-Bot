const { EmbedBuilder } = require("discord.js");

const { engine } = require('../cogs/verification');

module.exports = {
  name: "interactionCreate",
  async execute(interaction) {
    const client = interaction.client;

    if (interaction.user.bot) return;

    /* ═══════════ verification handlers — FIRST ═══════════ */

    /* verify button */
    if (interaction.isButton() && interaction.customId === 'verify_start') {
      return engine.startVerify(interaction).catch(() => {});
    }

    /* captcha open modal button */
    if (interaction.isButton() && interaction.customId.startsWith('verify_captcha_open_')) {
      const token = interaction.customId.slice('verify_captcha_open_'.length);
      const modal = new (require('discord.js').ModalBuilder)()
        .setCustomId(`verify_captcha_modal_${token}`)
        .setTitle('enter code');
      modal.addComponents(new (require('discord.js').ActionRowBuilder)().addComponents(
        new (require('discord.js').TextInputBuilder)()
          .setCustomId('code')
          .setLabel('code')
          .setStyle(require('discord.js').TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10)
      ));
      return interaction.showModal(modal).catch(() => {});
    }

    /* captcha modal submit */
    if (interaction.isModalSubmit() && interaction.customId.startsWith('verify_captcha_modal_')) {
      const token = interaction.customId.slice('verify_captcha_modal_'.length);
      return engine.handleCaptchaModal(interaction, token).catch(() => {});
    }

    /* dm code modal submit */
    if (interaction.isModalSubmit() && interaction.customId === 'verify_dmcode_modal') {
      return engine.handleDmCodeModal(interaction).catch(() => {});
    }

    /* ping-protection history panels */
    const protectionStore = require('../cogs/protection/store');
    const protectionPanels = require('../cogs/protection/panels');
    const isAdmin = interaction.memberPermissions?.has('Administrator');
    const canManageProtection = isAdmin || interaction.memberPermissions?.has('ManageGuild');

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('protection-panel:')) {
      const [, guildId, targetId] = interaction.customId.split(':');
      if (!canManageProtection || interaction.guildId !== guildId) {
        return interaction.reply({ content: 'You cannot manage this protection panel.', ephemeral: true });
      }
      const view = interaction.values[0];
      if (view === 'delete' && !isAdmin) {
        return interaction.reply({ content: 'Only administrators can delete protection history.', ephemeral: true });
      }
      const target = await client.users.fetch(targetId).catch(() => null);
      if (!target) return interaction.reply({ content: 'That user could not be found.', ephemeral: true });
      return interaction.update(await protectionPanels.render(client, guildId, target, view));
    }

    if (interaction.isButton() && interaction.customId.startsWith('protection-purge-')) {
      const [action, guildId, targetId] = interaction.customId.slice('protection-purge-'.length).split(':');
      if (!isAdmin || interaction.guildId !== guildId) {
        return interaction.reply({ content: 'Only a server administrator can confirm this deletion.', ephemeral: true });
      }
      if (action === 'cancel') {
        const target = await client.users.fetch(targetId).catch(() => null);
        if (!target) return interaction.update({ content: 'The panel is no longer available.', embeds: [], components: [] });
        return interaction.update(await protectionPanels.render(client, guildId, target));
      }
      if (action === 'confirm') {
        try {
          await protectionStore.removeMemberHistory(guildId, targetId);
          return interaction.update({
            content: 'Ping and ping-moderation history for this user was deleted.',
            embeds: [],
            components: [],
            allowedMentions: { parse: [] },
          });
        } catch (error) {
          console.error('[ping protection] history deletion failed:', error.message);
          return interaction.reply({ content: 'Protection history could not be deleted.', ephemeral: true });
        }
      }
    }

    /* ═══════════ autocomplete ═══════════ */

    if (interaction.isAutocomplete()) {
      const command = client.commands.get(interaction.commandName);
      if (!command?.autocomplete) return;
      try {
        await command.autocomplete(interaction, client);
      } catch (err) {
        console.error(`Autocomplete error for ${interaction.commandName}:`, err?.message || err);
        await interaction.respond([]).catch(() => {});
      }
      return;
    }

    /* ═══════════ slash commands ═══════════ */

    if (interaction.isChatInputCommand() || interaction.isContextMenuCommand()) {
      const command = client.commands.get(interaction.commandName);
      if (!command) return;

      try {
        await command.execute(interaction, client);
      } catch (err) {
        console.error(`Error executing ${interaction.commandName}:`, err);
        const errorContent = "there was an error while executing this command.";
        try {
          if (interaction.deferred || interaction.replied) {
            await interaction.editReply({ content: errorContent }).catch(() => {});
          } else {
            await interaction.reply({ content: errorContent, flags: 64 }).catch(() => {});
          }
        } catch (e) {
          console.error("failed to send error message:", e.message);
        }
      }
      return;
    }

    /* ═══════════ other buttons (your existing logic) ═══════════ */

    if (interaction.isButton()) {
      if (interaction.customId.startsWith("debate_join_")) return;
      if (!interaction.customId.includes("|")) return;

      const [action, userId, prompt] = interaction.customId.split("|");
      if (interaction.user.id !== userId) {
        return interaction.reply({ content: "this is not for you!", flags: 64 });
      }

      try {
        if (action === "explain_yes") {
          await interaction.update({ content: "re-explaining in a different way...", components: [] });
          const command = client.commands.get("ask");
          if (command) {
            interaction.options = {
              getString: (name) => name === "question" ? `explain ${prompt} in a different way` : null
            };
            await command.execute(interaction, client);
          }
        } else if (action === "explain_no") {
          await interaction.update({ content: "okay, i won't explain it.", components: [] });
        }
      } catch (err) {
        console.error("button error:", err);
      }
      return;
    }

    if (interaction.isStringSelectMenu()) {
      if (interaction.customId.startsWith("search_select|")) return;
    }
  },
};
