const { SlashCommandBuilder } = require('discord.js');

const duel = require('../cogs/games/duel');
const gamble = require('../cogs/games/gamble');
const bomb = require('../cogs/games/bomb');
const juul = require('../cogs/games/juul');
const coinflip = require('../cogs/games/coinflip');
const dice = require('../cogs/games/dice');
const eightball = require('../cogs/games/eightball');
const connectFour = require('../cogs/games/connectFour');

function configureOption(option, opt) {
  option.setName(opt.name).setDescription(opt.description);
  if (opt.required) option.setRequired(true);
  if (typeof opt.min_length === 'number' && typeof option.setMinLength === 'function') option.setMinLength(opt.min_length);
  if (typeof opt.max_length === 'number' && typeof option.setMaxLength === 'function') option.setMaxLength(opt.max_length);
  if (typeof opt.min_value === 'number' && typeof option.setMinValue === 'function') option.setMinValue(opt.min_value);
  if (typeof opt.max_value === 'number' && typeof option.setMaxValue === 'function') option.setMaxValue(opt.max_value);
  if (Array.isArray(opt.choices) && typeof option.addChoices === 'function') {
    option.addChoices(...opt.choices.map((choice) => ({ name: choice.name, value: choice.value })));
  }
  return option;
}

function addOption(builder, opt) {
  switch (opt.type) {
    case 3: builder.addStringOption((option) => configureOption(option, opt)); break;
    case 4: builder.addIntegerOption((option) => configureOption(option, opt)); break;
    case 5: builder.addBooleanOption((option) => configureOption(option, opt)); break;
    case 6: builder.addUserOption((option) => configureOption(option, opt)); break;
    case 7: builder.addChannelOption((option) => configureOption(option, opt)); break;
    case 8: builder.addRoleOption((option) => configureOption(option, opt)); break;
    case 9: builder.addMentionableOption((option) => configureOption(option, opt)); break;
    case 10: builder.addNumberOption((option) => configureOption(option, opt)); break;
    case 11: builder.addAttachmentOption((option) => configureOption(option, opt)); break;
    default: throw new Error(`Unsupported option type ${opt.type} on ${opt.name}`);
  }
}

function addSubcommand(builder, subcommandData) {
  builder.addSubcommand((sub) => {
    sub.setName(subcommandData.name).setDescription(subcommandData.description);
    for (const opt of subcommandData.options || []) addOption(sub, opt);
    return sub;
  });
}

function addGroup(builder, name, description, command) {
  const json = command.data.toJSON();
  builder.addSubcommandGroup((group) => {
    group.setName(name).setDescription(description);
    for (const subcommand of json.options || []) addSubcommand(group, subcommand);
    return group;
  });
}

const builder = new SlashCommandBuilder()
  .setName('games')
  .setDescription('Play all the minigames in one place');

addGroup(builder, 'duel', 'Duel players, earn tokens, buy gear and manage debt', duel);
addGroup(builder, 'gamble', 'Casino games and your wallet', gamble);
addGroup(builder, 'bomb', 'Pass the package bomb minigame', bomb);
addGroup(builder, 'juul', 'Chaos juul minigame', juul);

builder.addSubcommand((sub) =>
  sub.setName('connect-four')
    .setDescription('Challenge someone to Connect Four')
    .addUserOption((opt) => opt.setName('user').setDescription('Your opponent').setRequired(true))
);

for (const [name, command] of [['coinflip', coinflip], ['dice', dice], ['8ball', eightball]]) {
  const json = command.data.toJSON();
  addSubcommand(builder, { ...json, name });
}

module.exports = {
  data: builder,

  async execute(interaction, client) {
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand(false);

    if (!group) {
      if (sub === 'connect-four') {
        if (!interaction.guildId) {
          return interaction.reply({ content: 'This command only works in a server.', flags: 64 }).catch(() => {});
        }
        return connectFour.run(interaction);
      }
      if (sub === 'coinflip') return coinflip.execute(interaction, client);
      if (sub === 'dice') return dice.execute(interaction, client);
      if (sub === '8ball') return eightball.execute(interaction, client);
      return interaction.reply({ content: 'Unknown game. Pick a game from the /games menu.', flags: 64 }).catch(() => {});
    }

    if (group === 'duel') return duel.execute(interaction, client);
    if (group === 'gamble') return gamble.execute(interaction, client);
    if (group === 'bomb') return bomb.execute(interaction, client);
    if (group === 'juul') return juul.execute(interaction, client);
    return interaction.reply({ content: 'Unknown game. Pick a game from the /games menu.', flags: 64 }).catch(() => {});
  },
};
