const { automod, store, engine, modlog } = require('../cogs/moderation');

module.exports = {
  name: 'messageCreate',
  async execute(message) {
    if (!message.guild || message.author.bot || !message.member) return;
    const config = store.getConfig(message.guild.id);
    if (!config.enabled) return;
    if (!config.automodEnabled && !config.automodAiEnabled) return;

    try {
      /* rule-based automod first */
      const result = config.automodEnabled ? await automod.process(message) : null;

      /* if no rule tripped, let ai moderation read it */
      let ai = null;
      if (!result && config.automodAiEnabled) {
        ai = await automod.processAI(message);
      }

      if (!result && !ai) return;

      /* delete the message */
      await message.delete().catch(() => {});

      let reason;
      let extra = '';
      if (result) {
        reason = `automod: ${result.reasons.join(', ')}`;
        if (config.automodAction === 'warn') {
          await engine.warn(message.member, message.client.user.id, reason);
        } else if (config.automodAction === 'timeout') {
          await engine.timeout(message.member, message.client.user.id, 600000, reason);
        }
      } else {
        reason = `ai automod: ${ai.reasons.join(', ')}`;
        const cats = ai.categories?.length ? ` · categories: ${ai.categories.join(', ')}` : '';
        extra = `severity: \`${ai.severity}\`${cats}`;
        if (config.automodAiAction === 'warn') {
          await engine.warn(message.member, message.client.user.id, reason);
        } else if (config.automodAiAction === 'timeout') {
          await engine.timeout(message.member, message.client.user.id, 600000, reason);
        }
      }

      /* notify channel */
      const notice = await message.channel.send({
        content: `<@${message.author.id}> — ${reason}`,
      }).catch(() => null);
      if (notice) setTimeout(() => notice.delete().catch(() => {}), 5000);

      /* log */
      await modlog.log(message.guild.id, {
        type: 'warn',
        caseId: '(auto)',
        targetId: message.author.id,
        modId: ai ? 'auto-ai' : 'auto-escalation',
        reason,
        extra: `channel: <#${message.channel.id}>${extra ? `\n${extra}` : ''}`,
      }, message.client);
    } catch (e) {
      console.error('[moderation] messageCreate:', e.message);
    }
  },
};
