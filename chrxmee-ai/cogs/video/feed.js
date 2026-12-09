/* cogs/video/feed.js — read public feeds and pages. No platform API keys. */

// Real browser user agents. YouTube blocks many bot user agents and some
// datacenter IPs, so every request can try a different browser identity.
const BROWSER_UAS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
];
const CONSENT_COOKIE = "CONSENT=YES+cb.20210328-17-p0.en+FX+000; SOCS=CAI";
const FETCH_TIMEOUT_MS = 15_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isYoutubeUrl(url) {
  return /(^|\.)youtube\.com\//i.test(String(url)) || /youtu\.be\//i.test(String(url));
}

const PLATFORMS = {
  youtube: { label: "YouTube", kind: "feed", hint: "@handle, channel URL or UC... id" },
  twitch: { label: "Twitch", kind: "page", hint: "username (watches the public videos page)" },
  kick: { label: "Kick", kind: "page", hint: "username" },
  tiktok: { label: "TikTok", kind: "page", hint: "@username" },
  instagram: { label: "Instagram", kind: "page", hint: "username" },
  x: { label: "X / Twitter", kind: "page", hint: "username" },
  odysee: { label: "Odysee", kind: "feed", hint: "@name:1 or full RSS URL" },
  bitchute: { label: "BitChute", kind: "feed", hint: "channel name" },
  dailymotion: { label: "Dailymotion", kind: "feed", hint: "username" },
  soundcloud: { label: "SoundCloud", kind: "feed", hint: "numeric user id" },
  custom: { label: "Custom RSS / Atom", kind: "feed", hint: "any feed URL" },
  page: { label: "Any page", kind: "page", hint: "page URL + link filter (best effort)" },
};

const PAGE_SKIP = [
  "/login", "/signin", "/sign-in", "/signup", "/sign-up", "/register", "/privacy",
  "/terms", "/cookie", "/help", "/support", "/about", "/search", "/settings",
  "/account", "/notifications", "/explore", "/trending", "/download", "/logout",
];

function safeChar(code) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

function decodeEntities(text) {
  return String(text ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeChar(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function stripTags(text) {
  return decodeEntities(String(text ?? "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function unwrapCdata(text) {
  const raw = String(text ?? "").trim();
  const m = raw.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  return m ? m[1] : raw;
}

function pickTag(block, names) {
  for (const name of names) {
    const re = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, "i");
    const m = block.match(re);
    if (m) return m[1];
  }
  return "";
}

function absolute(url, base) {
  try {
    return new URL(decodeEntities(String(url).trim()), base).toString();
  } catch {
    return null;
  }
}

async function fetchText(url, opts = {}) {
  const tries = Math.max(1, Number(opts.tries) || (isYoutubeUrl(url) ? 3 : 2));
  let lastError = null;

  for (let attempt = 0; attempt < tries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeout || FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        redirect: "follow",
        headers: {
          "user-agent": BROWSER_UAS[attempt % BROWSER_UAS.length],
          accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,application/rss+xml,application/atom+xml,*/*;q=0.8",
          "accept-language": "en-US,en;q=0.9",
          "cache-control": "no-cache",
          pragma: "no-cache",
          ...(isYoutubeUrl(url) ? { cookie: CONSENT_COOKIE } : {}),
          ...(opts.headers || {}),
        },
      });

      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const detail = body.replace(/\s+/g, " ").trim().slice(0, 120);
        const error = new Error(`source returned HTTP ${res.status}${detail ? ` (${detail})` : ""}`);
        // Retry the errors that often go away with another address or identity.
        if ((res.status === 403 || res.status === 429 || res.status >= 500) && attempt + 1 < tries) {
          lastError = error;
          await sleep(500 * (attempt + 1));
          continue;
        }
        throw error;
      }
      return await res.text();
    } catch (err) {
      lastError = err.name === "AbortError" ? new Error("the source took too long to answer") : err;
      if (attempt + 1 < tries) await sleep(500 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError || new Error("the source did not answer");
}

function parseFeed(xml, baseUrl) {
  const items = [];
  const seen = new Set();
  const re = /<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match;
  while ((match = re.exec(String(xml || "")))) {
    const block = match[2];

    const title = stripTags(unwrapCdata(pickTag(block, ["title"]))) || "untitled";
    let url = "";

    const plainLink = unwrapCdata(pickTag(block, ["link"])).trim();
    if (plainLink && !/<[a-z]/i.test(plainLink) && /^(https?:\/\/|\/)/i.test(plainLink)) {
      url = plainLink;
    }

    if (!url) {
      const anchors = [...block.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
      const preferred =
        anchors.find((a) => !/rel=["'](self|enclosure|replies|hub)["']/i.test(a)) || anchors[0];
      const href = preferred && preferred.match(/href=["']([^"']+)["']/i);
      if (href) url = href[1];
    }

    if (!url) {
      const enclosure = block.match(/<enclosure\b[^>]*url=["']([^"']+)["']/i);
      if (enclosure) url = enclosure[1];
    }

    if (!url) {
      const guid = stripTags(unwrapCdata(pickTag(block, ["guid"])));
      if (/^https?:\/\//i.test(guid)) url = guid;
    }

    if (!url) continue;
    const fullUrl = absolute(url, baseUrl);
    if (!fullUrl) continue;

    const rawId = stripTags(unwrapCdata(pickTag(block, ["yt:videoId", "id", "guid"])));
    const id = rawId || fullUrl;
    if (seen.has(id)) continue;

    const mediaThumb = block.match(/<media:thumbnail\b[^>]*url=["']([^"']+)["']/i);
    const enclosureImg = block.match(/<enclosure\b[^>]*type=["']image\/[^"']*["'][^>]*url=["']([^"']+)["']/i)
      || block.match(/<enclosure\b[^>]*url=["']([^"']+)["'][^>]*type=["']image\//i);
    const inlineImg = block.match(/<img\b[^>]*src=["']([^"']+)["']/i);
    const thumbRaw = mediaThumb?.[1] || enclosureImg?.[1] || inlineImg?.[1] || "";
    const thumbnail = thumbRaw ? absolute(thumbRaw, baseUrl) : null;

    const description = stripTags(
      unwrapCdata(pickTag(block, ["media:description", "summary", "content:encoded", "description"]))
    ).slice(0, 500);

    const author = stripTags(unwrapCdata(pickTag(block, ["media:credit", "dc:creator", "author"])));
    const published = stripTags(unwrapCdata(pickTag(block, ["published", "updated", "pubDate", "dc:date"])));

    items.push({
      id: String(id),
      title,
      url: fullUrl,
      published: published || null,
      author: author || null,
      description: description || null,
      thumbnail: thumbnail || null,
    });
    seen.add(id);
  }
  return items;
}

function extractLinks(html, pageUrl, matchText) {
  const filters = String(matchText || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const items = [];
  const seen = new Set();
  const re = /<a\b([^>]*)>([\s\S]{0,400}?)<\/a>/gi;
  let match;
  while ((match = re.exec(String(html || "")))) {
    const attrs = match[1] || "";
    const hrefMatch = attrs.match(/href=["']([^"']+)["']/i);
    if (!hrefMatch) continue;

    const href = decodeEntities(hrefMatch[1]).trim();
    if (!href || href.startsWith("#") || /^(javascript|mailto|tel):/i.test(href)) continue;

    const url = absolute(href, pageUrl);
    if (!url || url.startsWith("javascript:")) continue;

    const lower = url.toLowerCase();
    if (filters.length) {
      if (!filters.some((f) => lower.includes(f))) continue;
    } else {
      const path = lower.replace(/^https?:\/\/[^/]+/i, "");
      if (!path || path === "/" || PAGE_SKIP.some((skip) => path.startsWith(skip))) continue;
      if (lower === String(pageUrl).toLowerCase()) continue;
    }

    const text = stripTags(match[2]);
    if (!text || text.length < 2) continue;
    if (seen.has(url)) continue;

    seen.add(url);
    items.push({
      id: url,
      title: text.slice(0, 200),
      url,
      published: null,
      author: null,
      description: null,
      thumbnail: null,
    });
    if (items.length >= 80) break;
  }
  return items;
}

function youtubeFeed(channelId) {
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
}

function youtubeFeedUrls(channelId) {
  if (!channelId || !/^UC[\w-]{22}$/.test(channelId)) return [];
  // The www host sometimes returns HTTP 503 while the bare host works.
  return [
    `https://youtube.com/feeds/videos.xml?channel_id=${channelId}`,
    `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`,
  ];
}

// YouTube serves the feed with `cache-control: max-age=900`, so a plain
// request can be 15 minutes old. A changing query string skips that cache.
function freshFeedUrl(url) {
  const bucket = Math.floor(Date.now() / 300_000);
  return `${url}${url.includes("?") ? "&" : "?"}_cb=${bucket}`;
}

async function resolveYoutube(account) {
  const raw = String(account || "").trim();
  const idInAccount = raw.match(/(?:channel_id=|channel\/)(UC[\w-]{22})/) || raw.match(/(UC[\w-]{22})/);
  if (idInAccount) {
    return { channelId: idInAccount[1], feedUrl: youtubeFeed(idInAccount[1]) };
  }

  let pageUrl;
  if (/^https?:\/\//i.test(raw)) pageUrl = raw;
  else if (raw.startsWith("@")) pageUrl = `https://www.youtube.com/${raw}`;
  else pageUrl = `https://www.youtube.com/@${raw}`;

  let lastError = null;
  const pages = [pageUrl, `${pageUrl.replace(/\/+$/, "")}/videos`];

  for (const url of pages) {
    try {
      const html = await fetchText(url);
      const found =
        html.match(/<link[^>]*rel=["']canonical["'][^>]*href=["'][^"']*channel\/(UC[\w-]{22})/i) ||
        html.match(/<link[^>]*href=["'][^"']*channel\/(UC[\w-]{22})[^"']*["'][^>]*rel=["']canonical["']/i) ||
        html.match(/<meta\s+itemprop=["']identifier["']\s+content=["'](UC[\w-]{22})["']/i) ||
        html.match(/"externalId":"(UC[\w-]{22})"/) ||
        html.match(/"channelId":"(UC[\w-]{22})"/) ||
        html.match(/channel\/(UC[\w-]{22})/);
      if (found) return { channelId: found[1], feedUrl: youtubeFeed(found[1]) };
    } catch (err) {
      lastError = err;
    }
  }

  throw new Error(
    `could not find the YouTube channel id${lastError ? ` (${lastError.message})` : ""}. use the full channel URL or the UC... id.`
  );
}

/** Read the public /videos page when the XML feed is blocked or stale. */
async function fetchYoutubePage(feed, channelId) {
  const handle = String(feed.account || "").trim();
  const pages = [];

  if (channelId) {
    pages.push(`https://www.youtube.com/channel/${channelId}/videos`);
    pages.push(`https://www.youtube.com/channel/${channelId}/shorts`);
  }
  if (/^https?:\/\//i.test(handle)) {
    const base = handle.replace(/\/+$/, "");
    pages.push(`${base}/videos`, `${base}/shorts`);
  } else if (handle) {
    const base = `https://www.youtube.com/@${handle.replace(/^@/, "")}`;
    pages.push(`${base}/videos`, `${base}/shorts`);
  }

  let lastError = null;
  for (const url of pages) {
    try {
      const html = await fetchText(url, { tries: 1 });
      const items = parseYoutubePage(html);
      if (items.length) return items;
      lastError = new Error("the channel page showed no videos");
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("the channel page showed no videos");
}

function decodeJsonText(text) {
  try {
    return JSON.parse(`"${text}"`);
  } catch {
    return String(text || "");
  }
}

function relativeDate(text) {
  const m = String(text || "").match(
    /(\d+)\s*(month|minute|hour|week|year|mo|min|sec|s|m|h|d|w|y)s?\s+ago/i
  );
  if (!m) return null;
  const unit = m[2].toLowerCase();
  const table = {
    s: 1e3,
    sec: 1e3,
    m: 60e3,
    min: 60e3,
    h: 36e5,
    hour: 36e5,
    d: 864e5,
    day: 864e5,
    w: 6048e5,
    week: 6048e5,
    mo: 2592e6,
    month: 2592e6,
    y: 31536e6,
    year: 31536e6,
  };
  return new Date(Date.now() - Number(m[1]) * (table[unit] || 0)).toISOString();
}

/** Read video cards from a YouTube channel page (old and new layouts). */
function parseYoutubePage(html) {
  const items = [];
  const seen = new Set();
  const page = String(html || "");

  const add = (id, rawTitle, block, url) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const title = stripTags(decodeJsonText(rawTitle || "")) || "untitled";
    const ago = block ? block.match(/"content"\s*:\s*"([^"]{0,30}?\bago)"/i) : null;
    items.push({
      id,
      title,
      url: url || `https://www.youtube.com/watch?v=${id}`,
      published: ago ? relativeDate(ago[1]) : null,
      author: null,
      description: null,
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    });
  };

  // current layout: lockupViewModel cards
  for (const block of page.split('"lockupViewModel":').slice(1)) {
    if (items.length >= 30) break;
    const id =
      block.match(/^\s*\{\s*"contentId"\s*:\s*"([\w-]{11})"/) ||
      block.match(/i\.ytimg\.com\/vi\/([\w-]{11})\//);
    if (!id) continue;
    const title = block.match(
      /"lockupMetadataViewModel"\s*:\s*\{\s*"title"\s*:\s*\{\s*"content"\s*:\s*"((?:[^"\\]|\\.)*)"/
    );
    add(id[1], title ? title[1] : "", block);
  }

  // shorts grid: shortsLockupViewModel cards
  for (const block of page.split('"shortsLockupViewModel":').slice(1)) {
    if (items.length >= 30) break;
    const id =
      block.match(/"entityId"\s*:\s*"shorts-shelf-item-([\w-]{11})"/) ||
      block.match(/"reelWatchEndpoint"\s*:\s*\{\s*"videoId"\s*:\s*"([\w-]{11})"/);
    if (!id) continue;
    const label = block.match(/"accessibilityText"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    let title = label ? decodeJsonText(label[1]) : "";
    title = title.replace(/,\s*[\d.,]+[KMB]?\s+views?.*$/i, "");
    add(id[1], title, block, `https://www.youtube.com/shorts/${id[1]}`);
  }

  // older layout: videoRenderer cards
  for (const block of page.split('"videoRenderer":').slice(1)) {
    if (items.length >= 30) break;
    const id = block.match(/^\s*\{\s*"videoId"\s*:\s*"([\w-]{11})"/);
    if (!id) continue;
    const title = block.match(
      /"title"\s*:\s*\{\s*"runs"\s*:\s*\[\s*\{\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)"/
    );
    add(id[1], title ? title[1] : "", block);
  }

  return items;
}

async function fetchYoutubeItems(feed) {
  const channelId =
    feed.resolvedId ||
    (String(feed.feedUrl || "").match(/(UC[\w-]{22})/) || [])[1] ||
    null;

  const urls = youtubeFeedUrls(channelId).map(freshFeedUrl);
  if (!urls.length && feed.feedUrl) urls.push(freshFeedUrl(feed.feedUrl));

  const errors = [];
  for (const url of urls) {
    try {
      // One try per link: YouTube rate limits this endpoint with HTTP 503, and
      // many quick retries only make the block last longer.
      const xml = await fetchText(url, { tries: 1 });
      const items = parseFeed(xml, url);
      if (items.length) return items;
      errors.push(`${url}: the feed was empty`);
    } catch (err) {
      errors.push(`${url}: ${err.message}`);
    }
  }

  try {
    const items = await fetchYoutubePage(feed, channelId);
    console.log(`[video] youtube page fallback returned ${items.length} video(s)`);
    return items;
  } catch (err) {
    errors.push(`channel page: ${err.message}`);
  }

  throw new Error(`YouTube did not answer. ${errors.join(" | ")}`.slice(0, 500));
}

function pageSource(platform, account) {
  const name = String(account || "").trim().replace(/^@/, "").replace(/\/+$/, "");
  const givenUrl = /^https?:\/\//i.test(name) ? name : null;

  switch (platform) {
    case "twitch":
      return {
        feedUrl: givenUrl || `https://www.twitch.tv/${name}/videos`,
        matchText: "/videos/",
      };
    case "kick":
      return { feedUrl: givenUrl || `https://kick.com/${name}`, matchText: null };
    case "tiktok":
      return { feedUrl: givenUrl || `https://www.tiktok.com/@${name}`, matchText: "/video/" };
    case "instagram":
      return {
        feedUrl: givenUrl || `https://www.instagram.com/${name}/`,
        matchText: "/p/,/reel/",
      };
    case "x":
      return { feedUrl: givenUrl || `https://x.com/${name}`, matchText: "/status/" };
    default:
      return { feedUrl: givenUrl || String(account || ""), matchText: null };
  }
}

/**
 * Turn a platform + account into a fetchable public source.
 * Nothing here calls a platform API: it is a public feed or a public page.
 */
async function resolveSource({ platform, account, feedUrl, matchText }) {
  const key = PLATFORMS[platform] ? platform : "custom";
  const cleanFeedUrl = String(feedUrl || "").trim();

  if (key === "custom" && !cleanFeedUrl && !/^https?:\/\//i.test(String(account || ""))) {
    throw new Error("custom needs a feed URL (or paste the feed URL as the account).");
  }

  if (key === "youtube") {
    const resolved = await resolveYoutube(account || cleanFeedUrl);
    return {
      platform: key,
      account: String(account || resolved.channelId),
      feedUrl: cleanFeedUrl || resolved.feedUrl,
      resolvedId: resolved.channelId,
      sourceKind: "feed",
      matchText: cleanFeedUrl ? matchText || null : null,
    };
  }

  if (PLATFORMS[key].kind === "page" && !cleanFeedUrl) {
    const page = pageSource(key, account);
    if (!page.feedUrl || !/^https?:\/\//i.test(page.feedUrl)) {
      throw new Error(`${PLATFORMS[key].label} needs a profile name or a full page URL.`);
    }
    return {
      platform: key,
      account: String(account || page.feedUrl),
      feedUrl: page.feedUrl,
      resolvedId: null,
      sourceKind: "page",
      matchText: matchText || page.matchText || null,
    };
  }

  if (cleanFeedUrl) {
    return {
      platform: key,
      account: String(account || ""),
      feedUrl: cleanFeedUrl,
      resolvedId: null,
      sourceKind: key === "page" ? "page" : "feed",
      matchText: matchText || null,
    };
  }

  let url = String(account || "").trim();
  if (key === "odysee") {
    url = /^https?:\/\//i.test(url) ? url : `https://odysee.com/$/rss/${url}`;
  } else if (key === "bitchute") {
    url = /^https?:\/\//i.test(url)
      ? url
      : `https://www.bitchute.com/feeds/rss/channel/${url.replace(/\/+$/, "")}/`;
  } else if (key === "dailymotion") {
    url = /^https?:\/\//i.test(url) ? url : `https://www.dailymotion.com/rss/user/${url}`;
  } else if (key === "soundcloud") {
    url = /^https?:\/\//i.test(url)
      ? url
      : `https://feeds.soundcloud.com/users/soundcloud:users:${url}/sounds.rss`;
  }

  if (!/^https?:\/\//i.test(url)) {
    throw new Error(
      `I need a feed address for ${PLATFORMS[key].label}. ${PLATFORMS[key].hint}.`
    );
  }

  return {
    platform: key,
    account: String(account || ""),
    feedUrl: url,
    resolvedId: null,
    sourceKind: "feed",
    matchText: matchText || null,
  };
}

async function fetchItems(feed) {
  if (feed.platform === "youtube") return fetchYoutubeItems(feed);

  const text = await fetchText(feed.feedUrl);
  if (!text || text.length < 40) throw new Error("the source returned an empty page");
  if (feed.sourceKind === "page") {
    return extractLinks(text, feed.feedUrl, feed.matchText);
  }
  const items = parseFeed(text, feed.feedUrl);
  if (!items.length && /<html[\s>]/i.test(text)) {
    throw new Error("that link is a web page, not a feed. use platform 'Any page'.");
  }
  return items;
}

function parseColor(value) {
  const raw = String(value || "").trim().replace(/^#/, "");
  return /^[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : null;
}

module.exports = {
  PLATFORMS,
  fetchText,
  fetchItems,
  parseFeed,
  parseYoutubePage,
  fetchYoutubePage,
  youtubeFeedUrls,
  extractLinks,
  resolveSource,
  parseColor,
};
