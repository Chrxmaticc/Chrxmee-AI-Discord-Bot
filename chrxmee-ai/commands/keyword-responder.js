const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits } = require('discord.js');

function isMod(interaction) {
  return interaction.member && (
    interaction.member.permissions.has(PermissionFlagsBits.ManageMessages) ||
    interaction.member.permissions.has(PermissionFlagsBits.Administrator)
  );
}

/* keyword responses live in the `keyword_responder` postgres table */
async function getKeywords(client, guildId) {
  const pool = client?.pool;
  if (!pool) return {};
  const { rows } = await pool.query(
    `SELECT keyword, response, match_type FROM keyword_responder WHERE guild_id = $1 ORDER BY keyword ASC`,
    [guildId]
  );
  const out = {};
  for (const row of rows) out[row.keyword] = { message: row.response, match: row.match_type };
  return out;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('keyword-responder')
    .setDescription('Manage keyword auto-responses')
    .addSubcommand(sub =>
      sub.setName('add')
        .setDescription('Add a keyword response')
        .addStringOption(opt => opt.setName('keyword').setDescription('The keyword to listen for').setRequired(true))
        .addStringOption(opt => opt.setName('message').setDescription('What the bot should say').setRequired(true))
        .addStringOption(opt => opt.setName('match').setDescription('Match type').setRequired(false)
          .addChoices(
            { name: '🔍 Contains (anywhere in message)', value: 'contains' },
            { name: '🎯 Exact match only', value: 'exact' }
          ))
    )
    .addSubcommand(sub =>
      sub.setName('remove')
        .setDescription('Remove a keyword response')
        .addStringOption(opt => opt.setName('keyword').setDescription('Keyword to remove').setRequired(true))
    )
    .addSubcommand(sub => sub.setName('list').setDescription('List all keyword responses'))
    .addSubcommand(sub => sub.setName('clear').setDescription('Clear ALL keyword responses for this server')),

  async execute(interaction, client) {
    if (!isMod(interaction)) return interaction.reply({ content: '❌ You need **Manage Messages** or **Administrator** permission.', ephemeral: true });

    await interaction.deferReply({ ephemeral: true });

    const pool = interaction.client.pool || client?.pool;
    if (!pool) {
      return interaction.editReply({ content: '❌ database is not connected, try again in a second.' });
    }

    const guildId = interaction.guild.id;
    const sub = interaction.options.getSubcommand();

    if (sub === 'add') {
      const keyword = interaction.options.getString('keyword').toLowerCase().trim();
      const message = interaction.options.getString('message');
      const match = interaction.options.getString('match') || 'contains';

      await pool.query(
        `INSERT INTO keyword_responder (guild_id, keyword, response, match_type, created_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (guild_id, keyword) DO UPDATE SET response = $3, match_type = $4`,
        [guildId, keyword, message, match, interaction.user.id]
      );

      return interaction.editReply({ embeds: [new EmbedBuilder().setColor('#00ff00').setTitle('✅ Keyword Added!')
        .addFields(
          { name: '🔑 Keyword', value: `\`${keyword}\``, inline: true },
          { name: '🎯 Match Type', value: match === 'exact' ? '🎯 Exact' : '🔍 Contains', inline: true },
          { name: '💬 Response', value: message, inline: false }
        )] });
    }

    if (sub === 'remove') {
      const keyword = interaction.options.getString('keyword').toLowerCase().trim();
      const res = await pool.query(
        `DELETE FROM keyword_responder WHERE guild_id = $1 AND keyword = $2`,
        [guildId, keyword]
      );
      if (res.rowCount === 0) return interaction.editReply(`❌ No keyword **${keyword}** found!`);
      return interaction.editReply(`✅ Keyword **${keyword}** removed!`);
    }

    if (sub === 'list') {
      const keywords = await getKeywords(interaction.client, guildId);
      const entries = Object.entries(keywords);
      if (entries.length === 0) return interaction.editReply('📋 No keywords set! Use `/keyword-responder add` to add one.');
      const lines = entries.map(([kw, val]) => `\`${kw}\` — ${val.match === 'exact' ? '🎯 Exact' : '🔍 Contains'} → ${val.message.slice(0, 50)}${val.message.length > 50 ? '...' : ''}`).join('\n');
      return interaction.editReply({ embeds: [new EmbedBuilder().setColor('#2f3136').setTitle(`📋 Keyword Responses (${entries.length})`).setDescription(lines)] });
    }

    if (sub === 'clear') {
      await pool.query(`DELETE FROM keyword_responder WHERE guild_id = $1`, [guildId]);
      return interaction.editReply('✅ All keyword responses cleared!');
    }
  },

  // fired from events/messageCreate.js
  handleKeywords: async function(msg, client) {
    if (msg.author.bot || !msg.guild) return;
    const pool = client?.pool;
    if (!pool) return;

    let rows;
    try {
      const res = await pool.query(
        `SELECT keyword, response, match_type FROM keyword_responder WHERE guild_id = $1 LIMIT 500`,
        [msg.guild.id]
      );
      rows = res.rows;
    } catch (err) {
      console.warn('[keywords] query failed:', err.message);
      return;
    }
    if (!rows.length) return;

    const content = msg.content.toLowerCase();
    for (const row of rows) {
      const matched = row.match_type === 'exact'
        ? content === row.keyword
        : content.includes(row.keyword);
      if (matched) {
        await msg.reply(row.response).catch(() => {});
        break; // only fire first match.
      }
    }
  }
};
