const { store, modlog } = require('../cogs/moderation');
const protectionStore = require('../cogs/protection/store');
const staffStore = require('../cogs/protection/staff');

module.exports = {
  name: 'guildMemberRemove',
  async execute(member) {
    await protectionStore.markMemberLeft(member.guild.id, member.id).catch((error) =>
      console.error('[ping protection] member leave retention failed:', error.message)
    );
    await staffStore.closeOpenShift(member.client, member.guild.id, member.id).catch((error) =>
      console.error('[staff] member leave shift cleanup failed:', error.message)
    );
    const config = store.getConfig(member.guild.id);
    if (!config.enabled) return;

    try {
      await modlog.logRaw(member.guild.id, 'logLeaves', {
        color: 0xff8c42,
        title: `member left`,
        body: `<@${member.id}> · ${member.user.username}\n-# joined <t:${Math.floor((member.joinedTimestamp || Date.now()) / 1000)}:R>`,
      }, member.client);
    } catch (e) {
      console.error('[moderation] guildMemberRemove:', e.message);
    }
  },
};
