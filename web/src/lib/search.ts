// Web search + page fetch, no API key needed.
// Search: DuckDuckGo HTML endpoint (with a lite endpoint fallback). Fetch: strips HTML to text.

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function decode(s: string) {
  return s
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x2F;/g, "/")
    .replace(/\s+/g, " ")
    .trim();
}

function htmlToText(html: string) {
  return decode(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<\/(p|div|li|h\d|tr|br)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
  ).replace(/(\n\s*){2,}/g, "\n\n");
}

function cleanUrl(url: string) {
  try {
    if (url.startsWith("//duckduckgo.com/l/") || url.includes("duckduckgo.com/l/")) {
      const u = new URL(url.startsWith("//") ? "https:" + url : url);
      const target = u.searchParams.get("uddg");
      if (target) return target;
    }
  } catch {}
  return url;
}

interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

function parseHtml(html: string, max: number): SearchHit[] {
  const results: SearchHit[] = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && results.length < max) {
    results.push({ title: decode(m[2]), url: cleanUrl(m[1]), snippet: decode(m[3]).slice(0, 300) });
  }
  return results;
}

function parseLite(html: string, max: number): SearchHit[] {
  const results: SearchHit[] = [];
  const re = /<a[^>]+class="result-link"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<td[^>]+class="result-snippet"[^>]*>([\s\S]*?)<\/td>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && results.length < max) {
    results.push({ title: decode(m[2]), url: cleanUrl(m[1]), snippet: decode(m[3]).slice(0, 300) });
  }
  return results;
}

export async function webSearch(query: string, max = 6) {
  const tries = [
    { url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, parse: parseHtml },
    { url: `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`, parse: parseLite },
  ];
  let lastErr = "";
  for (const t of tries) {
    try {
      const res = await fetch(t.url, { headers: { "user-agent": UA, accept: "text/html" }, signal: AbortSignal.timeout(10000) });
      if (!res.ok) {
        lastErr = `search http ${res.status}`;
        continue;
      }
      const results = t.parse(await res.text(), max);
      if (results.length) return { query, results };
      lastErr = "no results";
    } catch (e: any) {
      lastErr = e?.message || "search failed";
    }
  }
  return { query, results: [], error: lastErr };
}

export async function fetchUrl(url: string) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return { url, error: "only http(s) URLs" };
    // Block obvious internal addresses.
    const host = u.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "0.0.0.0" ||
      host === "[::1]" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
    ) {
      return { url, error: "blocked address" };
    }
    const res = await fetch(u, {
      headers: { "user-agent": UA, accept: "text/html,application/json,text/plain,*/*" },
      signal: AbortSignal.timeout(15000),
      redirect: "follow",
    });
    const ct = res.headers.get("content-type") || "";
    const raw = await res.text();
    let text: string;
    if (ct.includes("json")) text = JSON.stringify(JSON.parse(raw), null, 1);
    else if (ct.includes("html")) text = htmlToText(raw);
    else text = raw;
    return { url: res.url || url, status: res.status, contentType: ct, text: text.slice(0, 8000), truncated: text.length > 8000 };
  } catch (e: any) {
    return { url, error: e?.message || "fetch failed" };
  }
}
