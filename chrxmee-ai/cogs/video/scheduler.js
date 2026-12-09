/* cogs/video/scheduler.js — check every release feed on its own interval */
const store = require("./store");
const checker = require("./checker");

const TICK_MS = 60_000;
let timer = null;

async function tick(client) {
  let feeds;
  try {
    feeds = await store.dueFeeds(25);
  } catch (err) {
    console.error("[video] scheduler query failed:", err.message);
    return;
  }

  for (const feed of feeds) {
    try {
      const result = await checker.checkFeed(client, feed);
      if (result?.posted) console.log(`[video] feed #${feed.id} posted ${result.posted} release(s)`);
    } catch (err) {
      console.error(`[video] feed #${feed.id} check failed:`, err.message);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function start(client) {
  if (timer) return;
  if (!client || !client.pool) {
    console.error("[video] scheduler needs client.pool");
    return;
  }
  store.setPool(client.pool);
  store
    .ensureTables(client.pool)
    .then(() => console.log("[video] tables ready"))
    .catch((err) => console.error("[video] table init failed:", err.message));

  timer = setInterval(() => {
    tick(client).catch((err) => console.error("[video] tick failed:", err.message));
  }, TICK_MS);

  setTimeout(() => {
    tick(client).catch((err) => console.error("[video] first tick failed:", err.message));
  }, 20_000);

  console.log("[video] scheduler started");
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, tick, TICK_MS };
