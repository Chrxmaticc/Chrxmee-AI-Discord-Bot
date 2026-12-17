const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const casino = require("../cogs/gambling/casino");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("coinflip")
    .setDescription("Wager on a coin flip using your economy balance")
    .addStringOption((option) => option.setName("side").setDescription("Choose heads or tails").setRequired(true)
      .addChoices({ name: "Heads", value: "heads" }, { name: "Tails", value: "tails" }))
    .addIntegerOption((option) => option.setName("wager").setDescription("Amount to wager").setRequired(true).setMinValue(1).setMaxValue(1000000)),
  async execute(interaction) {
    const side = interaction.options.getString("side");
    const wager = interaction.options.getInteger("wager");
    const result = Math.random() < 0.5 ? "heads" : "tails";
    const payout = result === side ? wager * 2 : 0;
    const settled = await casino.wager(interaction.client, interaction.user.id, wager, payout, "coinflip");
    if (!settled.ok) return interaction.reply({ content: `Not enough cash. Your balance is **${settled.balance}**.`, ephemeral: true });
    const won = payout > 0;
    return interaction.reply({
      embeds: [new EmbedBuilder()
        .setColor(won ? 0x57f287 : 0xed4245)
        .setTitle("Coinflip")
        .setDescription(`It landed on **${result}**. You ${won ? `won **${wager}**` : `lost **${wager}**`}.`)
        .addFields({ name: "Balance", value: `${settled.balance}`, inline: true })],
    });
  },
};
