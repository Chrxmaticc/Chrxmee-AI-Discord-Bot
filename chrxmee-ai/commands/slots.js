const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const casino = require("../cogs/gambling/casino");

const SYMBOLS = ["🍒", "🍋", "🍇", "🔔", "⭐"];

module.exports = {
  data: new SlashCommandBuilder()
    .setName("slots")
    .setDescription("Play the slots using your economy balance")
    .addIntegerOption((option) => option.setName("wager").setDescription("Amount to wager").setRequired(true).setMinValue(1).setMaxValue(1000000)),
  async execute(interaction) {
    const wager = interaction.options.getInteger("wager");
    const symbols = Array.from({ length: 3 }, () => SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)]);
    const payout = symbols.every((symbol) => symbol === symbols[0]) ? wager * 5
      : new Set(symbols).size === 2 ? wager * 2 : 0;
    const settled = await casino.wager(interaction.client, interaction.user.id, wager, payout, "slots");
    if (!settled.ok) return interaction.reply({ content: `Not enough cash. Your balance is **${settled.balance}**.`, ephemeral: true });
    return interaction.reply({
      embeds: [new EmbedBuilder()
        .setColor(payout ? 0x57f287 : 0xed4245)
        .setTitle("Slots")
        .setDescription(`┏ ${symbols.join(" ┃ ")} ┓\n${payout ? `You won **${payout - wager}**!` : `You lost **${wager}**.`}`)
        .addFields({ name: "Balance", value: `${settled.balance}`, inline: true })],
    });
  },
};
