// cogs/ai/images.js
// Image generation + image editing helpers.
//
// Generation: Pollinations classic API (no key needed).
// Editing:    Navy /v1/images/generations with image_url (uses NAVY_API_KEY).
//             Free edit-capable models first, then paid-ish ones if available.

const IMAGE_BASE = "https://image.pollinations.ai/prompt";
const NAVY_URL = "https://api.navy/v1/images/generations";

// Free models that accept `image_url` for editing, best first.
// If a model is unavailable on the account the next one is tried.
const NAVY_IMAGE_MODELS = ["nano-banana-2.1", "flux.2-klein", "p-image"];
let warnedMissingKey = false;

function randomSeed() {
  return Math.floor(Math.random() * 1_000_000);
}

function imagineUrl(prompt, { width = 1024, height = 1024, seed = randomSeed() } = {}) {
  return `${IMAGE_BASE}/${encodeURIComponent(prompt)}?width=${width}&height=${height}&seed=${seed}&nologo=true`;
}

/**
 * Classic Pollinations image request with a reference image. Kept as a last
 * resort (the classic API currently restricts kontext, so this may not edit).
 */
function referenceImageUrl(prompt, sourceUrl, { width = 1024, height = 1024 } = {}) {
  const params = new URLSearchParams({
    width: String(width),
    height: String(height),
    nologo: "true",
    seed: String(randomSeed()),
    image: sourceUrl,
  });
  return `${IMAGE_BASE}/${encodeURIComponent(prompt)}?${params.toString()}`;
}

function extractImageResult(data) {
  const item = data?.data?.[0] || data?.images?.[0] || data?.output?.[0];
  if (!item) return null;
  if (typeof item === "string") return item.startsWith("http") || item.startsWith("data:") ? item : null;
  if (item.url) return item.url;
  if (item.b64_json) return `data:image/png;base64,${item.b64_json}`;
  if (item.base64) return `data:image/png;base64,${item.base64}`;
  return null;
}

/**
 * Generate or edit an image through Navy. Pass `sourceUrl` to edit.
 * Returns { url, model } or null when no key / no model succeeded.
 */
async function navyImage(prompt, { sourceUrl = null, size = "1024x1024", timeoutMs = 60_000 } = {}) {
  const apiKey = process.env.NAVY_API_KEY;
  if (!apiKey) {
    if (!warnedMissingKey) {
      console.warn("[ai images] NAVY_API_KEY missing — ai image editing is unavailable");
      warnedMissingKey = true;
    }
    return null;
  }

  // Edit-capable models first; plain models still work for generation.
  const models = sourceUrl ? NAVY_IMAGE_MODELS : ["nano-banana-2.1", "flux.2-klein"];

  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const body = {
        model,
        prompt,
        size,
        sync: true,
        response_format: "url",
      };
      if (sourceUrl) body.image_url = sourceUrl;

      const res = await fetch(NAVY_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        console.error(`[ai images] navy ${model} ${res.status}: ${text.slice(0, 160)}`);
        continue;
      }

      const data = await res.json().catch(() => null);
      const url = extractImageResult(data);
      if (url) return { url, model };
      console.error(`[ai images] navy ${model} returned no image`);
    } catch (err) {
      console.error(`[ai images] navy ${model} failed:`, err.message);
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

/**
 * Download a generated image so it can be uploaded to Discord directly.
 * Returns null instead of throwing so callers can fall back to a remote embed.
 */
async function fetchImage(url, timeoutMs = 75_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      console.error(`[ai images] ${res.status} fetching generated image`);
      return null;
    }
    const type = (res.headers.get("content-type") || "").toLowerCase();
    if (type && !type.startsWith("image/")) {
      console.error(`[ai images] unexpected content-type ${type}`);
      return null;
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 1024) return null;
    return { buffer, contentType: type || "image/png" };
  } catch (err) {
    console.error("[ai images] fetch failed:", err.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  imagineUrl,
  referenceImageUrl,
  navyImage,
  fetchImage,
  randomSeed,
  NAVY_IMAGE_MODELS,
};
