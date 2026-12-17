const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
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

function boardText(grid) {
  return grid.map((row) => row.join("")).join("\n");
}

function render(grid, playerIds, currentIndex, finished = false) {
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
  const turn = finished ? "" : `\n${TOKENS[currentIndex]} <@${playerIds[currentIndex]}> to move`;
  return {
    content: `**Connect Four**\n${boardText(grid)}\n${TOKENS[0]} <@${playerIds[0]}> vs ${TOKENS[1]} <@${playerIds[1]}>${turn}`,
    components: rows,
    allowedMentions: { parse: [] },
  };
}

async function run(interaction) {
  if (!interaction.guildId) {
    return interaction.reply({ content: "Connect Four only works in a server.", flags: 64 }).catch(() => {});
  }
  const opponent = interaction.options.getUser("user");
  if (opponent.id === interaction.user.id || opponent.bot) {
    return interaction.reply({ content: "choose another human player.", flags: 64 });
  }
  const invitation = await interaction.reply({
    content: `<@${interaction.user.id}> challenged <@${opponent.id}> to Connect Four. You have 60 seconds to accept.`,
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("connect4:accept").setLabel("Accept").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("connect4:decline").setLabel("Decline").setStyle(ButtonStyle.Secondary)
    )],
    allowedMentions: { parse: [], users: [opponent.id] },
    fetchReply: true,
  });
  const inviteCollector = invitation.createMessageComponentCollector({
    componentType: ComponentType.Button,
    filter: (button) => button.user.id === opponent.id,
    time: 60_000,
    max: 1,
  });
  inviteCollector.on("collect", async (button) => {
    try {
      if (button.customId === "connect4:decline") {
        await button.update({ content: "Challenge declined.", components: [] });
        return;
      }
      const playerIds = [interaction.user.id, opponent.id];
      const grid = Array.from({ length: ROWS }, () => Array(COLUMNS).fill(EMPTY));
      let turn = 0;
      await button.update(render(grid, playerIds, turn));
      const game = invitation.createMessageComponentCollector({
        componentType: ComponentType.Button,
        filter: (click) => playerIds.includes(click.user.id),
        idle: 60_000,
        time: 30 * 60_000,
      });
      game.on("collect", async (click) => {
        try {
          if (click.user.id !== playerIds[turn]) {
            await click.reply({ content: "It is not your turn.", flags: 64 });
            return;
          }
          const column = Number(click.customId.split(":")[1]);
          if (!Number.isInteger(column) || column < 0 || column >= COLUMNS) return;
          let row = ROWS - 1;
          while (row >= 0 && grid[row][column] !== EMPTY) row -= 1;
          if (row < 0) {
            await click.reply({ content: "That column is full.", flags: 64 });
            return;
          }
          const token = TOKENS[turn];
          grid[row][column] = token;
          if (findWinner(grid, row, column, token)) {
            game.stop("winner");
            await click.update({
              ...render(grid, playerIds, turn, true),
              content: `🏆 <@${playerIds[turn]}> wins!\n${boardText(grid)}`,
            });
            return;
          }
          if (grid.every((line) => line.every((cell) => cell !== EMPTY))) {
            game.stop("draw");
            await click.update({
              ...render(grid, playerIds, turn, true),
              content: `It's a draw.\n${boardText(grid)}`,
            });
            return;
          }
          turn = 1 - turn;
          await click.update(render(grid, playerIds, turn));
        } catch (error) {
          console.error("[connect-four] move failed:", error.message);
          await click.reply({ content: "That move failed. Try again.", flags: 64 }).catch(() => {});
        }
      });
      game.on("end", async (_collected, reason) => {
        if (reason === "idle" || reason === "time") {
          await invitation.edit({
            ...render(grid, playerIds, turn, true),
            content: `Game ended due to inactivity.\n${boardText(grid)}`,
          }).catch(() => {});
        }
      });
    } catch (error) {
      console.error("[connect-four] accept failed:", error.message);
      await button.reply({ content: "Could not start the game.", flags: 64 }).catch(() => {});
    }
  });
  inviteCollector.on("end", async (collected) => {
    if (collected.size === 0) {
      await invitation.edit({ content: "Challenge expired.", components: [] }).catch(() => {});
    }
  });
}

module.exports = { run };
