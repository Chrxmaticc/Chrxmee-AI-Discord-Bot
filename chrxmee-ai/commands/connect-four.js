const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  SlashCommandBuilder,
} = require("discord.js");

const EMPTY = "⚪";
const TOKENS = ["🔴", "🟡"];
const COLUMNS = 7;
const ROWS = 6;

function findWinner(grid, row, column, token) {
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    let count = 1;
    for (const direction of [-1, 1]) {
      let r = row + dr * direction;
      let c = column + dc * direction;
      while (r >= 0 && r < ROWS && c >= 0 && c < COLUMNS && grid[r][c] === token) {
        count += 1;
        r += dr * direction;
        c += dc * direction;
      }
    }
    if (count >= 4) return true;
  }
  return false;
}

function render(grid, players, currentPlayer, finished = false) {
  const board = grid.map((row) => row.join("")).join("\n");
  const turn = finished ? "" : `\n${TOKENS[players.indexOf(currentPlayer)]} ${currentPlayer} to move`;
  const rows = [];
  for (let start = 0; start < COLUMNS; start += 5) {
    rows.push(new ActionRowBuilder().addComponents(
      ...Array.from({ length: Math.min(5, COLUMNS - start) }, (_, index) => {
        const column = start + index;
        return new ButtonBuilder()
          .setCustomId(`connect4:${column}`)
          .setLabel(String(column + 1))
          .setStyle(ButtonStyle.Primary)
          .setDisabled(finished || grid[0][column] !== EMPTY);
      })
    ));
  }
  return { content: `**Connect Four**\n${board}\n${TOKENS[players.indexOf(players[0])]} ${players[0]} vs ${TOKENS[1]} ${players[1]}${turn}`, components: rows };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("connect-four")
    .setDescription("Challenge someone to Connect Four")
    .setDMPermission(false)
    .addUserOption((option) => option.setName("user").setDescription("Your opponent").setRequired(true)),
  async execute(interaction) {
    const opponent = interaction.options.getUser("user");
    if (opponent.id === interaction.user.id || opponent.bot) {
      return interaction.reply({ content: "Choose another human player.", ephemeral: true });
    }
    const invitation = await interaction.reply({
      content: `${opponent}, ${interaction.user} challenged you to Connect Four. You have 60 seconds to accept.`,
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("connect4:accept").setLabel("Accept").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId("connect4:decline").setLabel("Decline").setStyle(ButtonStyle.Secondary)
      )],
      allowedMentions: { users: [opponent.id] },
      fetchReply: true,
    });
    const inviteCollector = invitation.createMessageComponentCollector({
      componentType: ComponentType.Button,
      filter: (button) => button.user.id === opponent.id,
      time: 60_000,
      max: 1,
    });
    inviteCollector.on("collect", async (button) => {
      if (button.customId === "connect4:decline") {
        await button.update({ content: "Challenge declined.", components: [] });
        return;
      }
      const players = [interaction.user.toString(), opponent.toString()];
      const playerIds = [interaction.user.id, opponent.id];
      const grid = Array.from({ length: ROWS }, () => Array(COLUMNS).fill(EMPTY));
      let turn = 0;
      await button.update(render(grid, players, players[turn]));
      const game = invitation.createMessageComponentCollector({
        componentType: ComponentType.Button,
        filter: (click) => playerIds.includes(click.user.id),
        idle: 60_000,
        time: 30 * 60_000,
      });
      game.on("collect", async (click) => {
        if (click.user.id !== playerIds[turn]) {
          await click.reply({ content: "It is not your turn.", ephemeral: true });
          return;
        }
        const column = Number(click.customId.split(":")[1]);
        if (!Number.isInteger(column) || column < 0 || column >= COLUMNS) return;
        let row = ROWS - 1;
        while (row >= 0 && grid[row][column] !== EMPTY) row -= 1;
        if (row < 0) {
          await click.reply({ content: "That column is full.", ephemeral: true });
          return;
        }
        const token = TOKENS[turn];
        grid[row][column] = token;
        if (findWinner(grid, row, column, token)) {
          game.stop("winner");
          await click.update({ ...render(grid, players, players[turn], true), content: `🏆 ${players[turn]} wins!\n${grid.map((line) => line.join("")).join("\n")}` });
          return;
        }
        if (grid.every((line) => line.every((cell) => cell !== EMPTY))) {
          game.stop("draw");
          await click.update({ ...render(grid, players, players[turn], true), content: `It's a draw.\n${grid.map((line) => line.join("")).join("\n")}` });
          return;
        }
        turn = 1 - turn;
        await click.update(render(grid, players, players[turn]));
      });
      game.on("end", async (_collected, reason) => {
        if (reason === "idle" || reason === "time") {
          const current = turn;
          await invitation.edit({
            ...render(grid, players, players[current], true),
            content: `Game ended due to inactivity.\n${grid.map((line) => line.join("")).join("\n")}`,
          }).catch(() => {});
        }
      });
    });
    inviteCollector.on("end", async (collected) => {
      if (collected.size === 0) await invitation.edit({ content: "Challenge expired.", components: [] }).catch(() => {});
    });
  },
};
