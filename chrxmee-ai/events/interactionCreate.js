const { EmbedBuilder, PermissionFlagsBits } = require("discord.js");

const { engine } = require('../cogs/verification');
const { getPreferences, installPreferenceHooks } = require('../utils/preferences');
const { isCommandDisabled } = require('../utils/toggles');

module.exports = {
  name: "interactionCreate",
  async execute(interaction) {
    const client = interaction.client;

    if (interaction.user.bot) return;

    // apply this user's reply preferences to every response from this interaction
    if (client.pool && !interaction.isAutocomplete()) {
      try {
        const prefs = await getPreferences(client.pool, interaction.user.id);
        installPreferenceHooks(interaction, prefs);
      } catch {}
    }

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

    if (interaction.isButton() && interaction.customId.startsWith("staff-activity:respond:")) {
      const checkId = interaction.customId.split(":")[2];
      const pool = client.pool;
      const checks = await pool.query(
        `SELECT id, target_roles FROM activity_checks
         WHERE guild_id = $1 AND id = $2 AND status = 'ACTIVE' AND end_time > NOW()
           AND message_id = $3`,
        [interaction.guildId, checkId, interaction.message.id]
      );
      const check = checks.rows[0];
      if (!check) return interaction.reply({ content: "This activity check has ended.", ephemeral: true });
      const targetRoles = Array.isArray(check.target_roles) ? check.target_roles : [];
      if (targetRoles.length && !targetRoles.some((roleId) => interaction.member.roles.cache.has(String(roleId)))) {
        return interaction.reply({ content: "You are not in a role required for this activity check.", ephemeral: true });
      }
      const response = await pool.query(
        `INSERT INTO activity_check_responses (activity_check_id, guild_id, user_id)
         VALUES ($1, $2, $3) ON CONFLICT (activity_check_id, user_id) DO NOTHING
         RETURNING id`,
        [check.id, interaction.guildId, interaction.user.id]
      );
      return interaction.reply({
        content: response.rowCount ? "Your activity response was recorded." : "You have already responded to this check.",
        ephemeral: true,
      });
    }

    if (interaction.isButton() && interaction.customId.startsWith("staff-loa:")) {
      const [, action, requestId] = interaction.customId.split(":");
      if (!interaction.guildId || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        return interaction.reply({ content: "Manage Server permission is required to review leave requests.", ephemeral: true });
      }
      if (action === "deny") {
        const modal = new (require("discord.js").ModalBuilder)()
          .setCustomId(`staff-loa-deny:${requestId}`)
          .setTitle("Deny leave request")
          .addComponents(new (require("discord.js").ActionRowBuilder)().addComponents(
            new (require("discord.js").TextInputBuilder)()
              .setCustomId("reason")
              .setLabel("Reason for denial")
              .setStyle(require("discord.js").TextInputStyle.Paragraph)
              .setRequired(true)
              .setMaxLength(1000)
          ));
        return interaction.showModal(modal);
      }
      if (action === "approve") {
        const result = await client.pool.query(
          `UPDATE loa_requests SET status = 'APPROVED', approver_id = $3, updated_at = NOW()
           WHERE guild_id = $1 AND id = $2 AND status = 'PENDING'
           RETURNING user_id, type`,
          [interaction.guildId, requestId, interaction.user.id]
        );
        if (!result.rowCount) return interaction.reply({ content: "That leave request was already reviewed or could not be found.", ephemeral: true });
        await client.pool.query(
          `INSERT INTO staff_profiles (guild_id, user_id, activity_status)
           VALUES ($1, $2, 'LOA')
           ON CONFLICT (guild_id, user_id) DO UPDATE SET activity_status = 'LOA', updated_at = NOW()`,
          [interaction.guildId, result.rows[0].user_id]
        );
        const embed = interaction.message.embeds[0]
          ? require("discord.js").EmbedBuilder.from(interaction.message.embeds[0]).setColor(0x22c55e)
            .addFields({ name: "Decision", value: `Approved by ${interaction.user}` })
          : undefined;
        return interaction.update({ embeds: embed ? [embed] : [], components: [] });
      }
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith("staff-loa-deny:")) {
      if (!interaction.guildId || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        return interaction.reply({ content: "Manage Server permission is required to review leave requests.", ephemeral: true });
      }
      const requestId = interaction.customId.split(":")[1];
      const reason = interaction.fields.getTextInputValue("reason").trim().slice(0, 1000);
      const result = await client.pool.query(
        `UPDATE loa_requests SET status = 'DENIED', approver_id = $3,
           rejection_reason = $4, updated_at = NOW()
         WHERE guild_id = $1 AND id = $2 AND status = 'PENDING'
         RETURNING user_id`,
        [interaction.guildId, requestId, interaction.user.id, reason]
      );
      if (!result.rowCount) return interaction.reply({ content: "That leave request was already reviewed or could not be found.", ephemeral: true });
      const embed = interaction.message.embeds[0]
        ? require("discord.js").EmbedBuilder.from(interaction.message.embeds[0]).setColor(0xef4444)
          .addFields({ name: "Decision", value: `Denied by ${interaction.user}: ${reason}`.slice(0, 1024) })
        : undefined;
      return interaction.update({ embeds: embed ? [embed] : [], components: [] });
    }

    /* ping-protection history panels */
    const protectionStore = require('../cogs/protection/store');
    const protectionPanels = require('../cogs/protection/panels');
    const isAdmin = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) || false;
    const canManageProtection = isAdmin || Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));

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

      // server admins can turn commands or whole plugins off with /toggle
      if (interaction.isChatInputCommand() && interaction.guildId && client.pool) {
        try {
          const disabled = await isCommandDisabled(client.pool, interaction.guildId, interaction.commandName);
          if (disabled) {
            return interaction.reply({
              content: `\`/${interaction.commandName}\` is disabled in this server. an admin can turn it on with \`/toggle\`.`,
              flags: 64,
            }).catch(() => {});
          }
        } catch {}
      }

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
