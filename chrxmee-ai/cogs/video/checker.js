/* cogs/video/checker.js — poll sources and post new releases */
const store = require("./store");
const source = require("./feed");
const { sendAnnouncement } = require("./announce");

const MAX_PER_CHECK = 3;
const inFlight = new Set();

function slim(item) {
  return {
    id: item.id,
    title: item.title,
    url: item.url,
    published: item.published || null,
    at: Date.now(),
  };
}

function passesFilters(feed, item) {
  if (feed.ignoreShorts && /shorts\//i.test(item.url)) return false;
  if (feed.keyword) {
    const haystack = `${item.title || ""} ${item.description || ""}`.toLowerCase();
    if (!haystack.includes(feed.keyword.toLowerCase())) return false;
  }
  return true;
}

async function checkFeed(client, feed, opts = {}) {
  if (!feed || inFlight.has(feed.id)) return { ok: false, skipped: true, posted: 0 };
  inFlight.add(feed.id);
  try {
    const defaults = await store.getDefaults(feed.guildId).catch(() => ({}));

    let items;
    try {
      items = await source.fetchItems(feed);
    } catch (err) {
      await store.markChecked(feed.id, { error: err.message }).catch(() => {});
      console.error(`[video] feed #${feed.id} read failed:`, err.message);
      return { ok: false, error: err.message, posted: 0 };
    }

    if (!items.length) {
      await store.markChecked(feed.id, { error: "no videos found at the source" }).catch(() => {});
      return { ok: false, error: "no videos found at the source", posted: 0 };
    }

    console.log(
      `[video] feed #${feed.id} read ${items.length} item(s), newest: ${items[0]?.title || "untitled"}`
    );

    // Manual force: send the newest video now, even if it is already saved.
    if (opts.force) {
      const item = items[0];
      try {
        await sendAnnouncement(client, feed, item, defaults);
        await store.markSeen(feed.id, [item.id]).catch(() => {});
        await store
          .markChecked(feed.id, { lastVideo: slim(item) })
          .catch((err) => console.error(`[video] feed #${feed.id} save failed:`, err.message));
        console.log(`[video] feed #${feed.id} force posted: ${item.title}`);
        return { ok: true, posted: 1, forced: true, fresh: 1, newest: slim(item) };
      } catch (err) {
        await store
          .markChecked(feed.id, { lastVideo: slim(item), error: err.message })
          .catch(() => {});
        console.error(`[video] feed #${feed.id} force post failed:`, err.message);
        return { ok: false, posted: 0, error: err.message, newest: slim(item) };
      }
    }

    // First sync: save the older videos and post the newest one once, so a
    // new feed shows a post right away. After this, only new videos post.
    if (!feed.lastChecked) {
      const older = items.slice(0, 300).slice(1);
      if (older.length) await store.markSeen(feed.id, older.map((item) => item.id)).catch(() => {});
      console.log(`[video] feed #${feed.id} first check saved ${older.length} older video(s), posting the newest`);
    }

    const candidates = items.slice(0, 120);
    const seen = await store.getSeen(feed.id, candidates.map((item) => item.id));
    const fresh = candidates.filter((item) => !seen.has(item.id));

    if (!fresh.length) {
      await store.markChecked(feed.id, { lastVideo: slim(items[0]) }).catch(() => {});
      return { ok: true, posted: 0, fresh: 0, newest: slim(items[0]) };
    }

    const skipped = fresh.filter((item) => !passesFilters(feed, item));
    if (skipped.length) await store.markSeen(feed.id, skipped.map((item) => item.id)).catch(() => {});
    if (skipped.length) {
      console.log(`[video] feed #${feed.id} skipped ${skipped.length} video(s) by keyword/shorts filters`);
    }

    const batch = fresh.filter((item) => passesFilters(feed, item)).slice(0, opts.limit || MAX_PER_CHECK);
    let posted = 0;
    const errors = [];

    for (const item of batch) {
      try {
        await sendAnnouncement(client, feed, item, defaults);
        await store.markSeen(feed.id, [item.id]);
        posted += 1;
      } catch (err) {
        errors.push(err.message);
        console.error(`[video] feed #${feed.id} post failed:`, err.message);
        break;
      }
    }

    await store
      .markChecked(feed.id, { lastVideo: slim(items[0]), error: errors[0] || null })
      .catch(() => {});
    if (!errors.length) await store.pruneSeen(feed.id).catch(() => {});

    return {
      ok: true,
      posted,
      fresh: fresh.length,
      skipped: skipped.length,
      errors,
      error: errors[0] || null,
      newest: slim(items[0]),
    };
  } finally {
    inFlight.delete(feed.id);
  }
}

module.exports = { checkFeed, passesFilters, MAX_PER_CHECK };
