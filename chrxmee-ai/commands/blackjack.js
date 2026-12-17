const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  EmbedBuilder,
  SlashCommandBuilder,
} = require("discord.js");
const casino = require("../cogs/gambling/casino");

const SUITS = ["♠", "♥", "♦", "♣"];
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];

function draw() {
  return { rank: RANKS[Math.floor(Math.random() * RANKS.length)], suit: SUITS[Math.floor(Math.random() * SUITS.length)] };
}

function score(hand) {
  let total = 0;
  let aces = 0;
  for (const card of hand) {
    if (card.rank === "A") {
      total += 11;
      aces += 1;
    } else {
      total += ["J", "Q", "K"].includes(card.rank) ? 10 : Number(card.rank);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return total;
}

function render(player, dealer, balance, ended = false, hideDealer = true) {
  const dealerCards = hideDealer ? `${dealer[0].rank}${dealer[0].suit} · 🂠` : dealer.map((card) => `${card.rank}${card.suit}`).join(" · ");
  const embed = new EmbedBuilder()
    .setColor(0x7c7ce0)
    .setTitle("Blackjack")
    .addFields(
      { name: `Your hand · ${score(player)}`, value: player.map((card) => `${card.rank}${card.suit}`).join(" · ") },
      { name: `Dealer${hideDealer ? "" : ` · ${score(dealer)}`}`, value: dealerCards },
      { name: "Balance", value: `${balance}`, inline: true }
    );
  const components = ended ? [] : [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("blackjack:hit").setLabel("Hit").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("blackjack:stand").setLabel("Stand").setStyle(ButtonStyle.Success)
  )];
  return { embeds: [embed], components };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("blackjack")
    .setDescription("Play a button-based blackjack hand")
    .addIntegerOption((option) => option.setName("wager").setDescription("Amount to wager").setRequired(true).setMinValue(1).setMaxValue(1000000)),
  async execute(interaction) {
    const wager = interaction.options.getInteger("wager");
    const reserved = await casino.reserve(interaction.client, interaction.user.id, wager, "blackjack");
    if (!reserved.ok) return interaction.reply({ content: `Not enough cash. Your balance is **${reserved.balance}**.`, ephemeral: true });

    const player = [draw(), draw()];
    const dealer = [draw(), draw()];
    const message = await interaction.reply({ ...render(player, dealer, reserved.balance), fetchReply: true });
    const natural = score(player) === 21;
    if (natural) {
      const dealerNatural = score(dealer) === 21;
      const payout = dealerNatural ? wager : Math.floor(wager * 2.5);
      const balance = await casino.settle(interaction.client, interaction.user.id, wager, payout, "blackjack");
      return message.edit({
        ...render(player, dealer, balance, true, false),
        content: dealerNatural ? "Both hands are blackjack — push."
          : `Blackjack! Payout: **${payout}**.`,
      });
    }

    const collector = message.createMessageComponentCollector({
      componentType: ComponentType.Button,
      filter: (button) => button.user.id === interaction.user.id,
      idle: 60_000,
      time: 10 * 60_000,
    });
    collector.on("collect", async (button) => {
      if (button.customId === "blackjack:hit") {
        player.push(draw());
        if (score(player) < 21) {
          await button.update(render(player, dealer, reserved.balance));
          return;
        }
      } else {
        while (score(dealer) < 17) dealer.push(draw());
      }

      collector.stop("complete");
      const playerScore = score(player);
      const dealerScore = score(dealer);
      const payout = playerScore > 21 ? 0
        : dealerScore > 21 || playerScore > dealerScore ? wager * 2
          : playerScore === dealerScore ? wager : 0;
      const balance = await casino.settle(interaction.client, interaction.user.id, wager, payout, "blackjack");
      const outcome = payout === 0 ? `You lost **${wager}**.`
        : payout === wager ? "Push — your wager was returned."
          : `You won **${payout - wager}**.`;
      await button.update({
        ...render(player, dealer, balance, true, false),
        content: outcome,
      });
    });
    collector.on("end", async (_collected, reason) => {
      if (reason !== "idle" && reason !== "time") return;
      await casino.settle(interaction.client, interaction.user.id, wager, 0, "blackjack");
      await message.edit({
        ...render(player, dealer, reserved.balance, true, false),
        content: "Blackjack hand ended due to inactivity; the wager was forfeited.",
      }).catch(() => {});
    });
  },
};
