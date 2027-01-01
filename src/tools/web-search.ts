// WebSearch: web search tool with configurable providers (Tavily, Brave, Serper, SearXNG) and zero-key DuckDuckGo fallback.
import type { Tool } from "../core/types.ts";
import { isFolderTrusted, loadSettings } from "../storage/settings.ts";
import { fail, intArg, strArg } from "./util.ts";

export type WebSearchProvider = "tavily" | "brave" | "serper" | "duckduckgo" | "searxng";

export interface WebSearchConfig {
  provider?: WebSearchProvider;
  apiKey?: string;
  timeoutMs?: number;
  baseUrl?: string;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchPayload {
  query: string;
  provider: WebSearchProvider;
  results: WebSearchResult[];
}

export const WEB_SEARCH_DEFAULT_RESULTS = 5;
export const WEB_SEARCH_MAX_RESULTS = 20;
const DEFAULT_TIMEOUT_MS = 15_000;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  hellip: "...",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeDomain(raw: string): string {
  let d = raw.trim().toLowerCase();
  d = d.replace(/^https?:\/\//, "");
  d = d.split("/")[0] ?? "";
  d = d.split(":")[0] ?? "";
  d = d.replace(/^\*\./, "").replace(/^\.+/, "").replace(/\.+$/, "");
  return d;
}

function matchesDomain(urlStr: string, domain: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  } catch {
    return false;
  }
}

export function filterResultsByDomain(
  results: WebSearchResult[],
  allowedDomains?: string[],
  blockedDomains?: string[],
): WebSearchResult[] {
  const allowed = (allowedDomains ?? []).map(normalizeDomain).filter(Boolean);
  const blocked = (blockedDomains ?? []).map(normalizeDomain).filter(Boolean);
  return results.filter((r) => {
    if (allowed.length > 0 && !allowed.some((d) => matchesDomain(r.url, d))) return false;
    if (blocked.length > 0 && blocked.some((d) => matchesDomain(r.url, d))) return false;
    return true;
  });
}

function resolveProviderConfig(
  cwd: string,
  override?: WebSearchConfig,
): { provider: WebSearchProvider; apiKey?: string; baseUrl?: string; timeoutMs: number } {
  let settingsCfg: WebSearchConfig | undefined;
  try {
    // Only trust project-level webSearch overrides (for example a custom SearXNG baseUrl)
    // in folders the user explicitly trusts, so an untrusted repo cannot steal a user's apiKey.
    const user = loadSettings({ cwd, trusted: false }).settings;
    const raw = loadSettings({ cwd, trusted: isFolderTrusted(cwd, user.trustedFolders) }).settings.webSearch;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      settingsCfg = raw as WebSearchConfig;
    }
  } catch {
    // Ignore settings load failures; fall back to env/override.
  }

  const rawBaseUrl = override?.baseUrl ?? settingsCfg?.baseUrl;
  const merged: WebSearchConfig = {
    provider: override?.provider ?? settingsCfg?.provider,
    apiKey: override?.apiKey ?? settingsCfg?.apiKey,
    timeoutMs: override?.timeoutMs ?? settingsCfg?.timeoutMs,
    baseUrl: typeof rawBaseUrl === "string" && rawBaseUrl.trim() ? rawBaseUrl.trim() : undefined,
  };
  const timeoutMs =
    typeof merged.timeoutMs === "number" && Number.isFinite(merged.timeoutMs) && merged.timeoutMs > 0
      ? merged.timeoutMs
      : DEFAULT_TIMEOUT_MS;

  if (merged.provider) {
    const envKey =
      merged.provider === "tavily"
        ? process.env.TAVILY_API_KEY
        : merged.provider === "brave"
          ? process.env.BRAVE_API_KEY
          : merged.provider === "serper"
            ? process.env.SERPER_API_KEY
            : undefined;
    const envBaseUrl = merged.provider === "searxng" ? process.env.SEARXNG_BASE_URL?.trim() || undefined : undefined;
    return {
      provider: merged.provider,
      apiKey: merged.apiKey || envKey || undefined,
      baseUrl: merged.provider === "searxng" ? merged.baseUrl || envBaseUrl : undefined,
      timeoutMs,
    };
  }

  if (process.env.TAVILY_API_KEY) return { provider: "tavily", apiKey: process.env.TAVILY_API_KEY, timeoutMs };
  if (process.env.BRAVE_API_KEY) return { provider: "brave", apiKey: process.env.BRAVE_API_KEY, timeoutMs };
  if (process.env.SERPER_API_KEY) return { provider: "serper", apiKey: process.env.SERPER_API_KEY, timeoutMs };
  if (process.env.SEARXNG_BASE_URL?.trim()) {
    return { provider: "searxng", baseUrl: process.env.SEARXNG_BASE_URL.trim(), timeoutMs };
  }
  return { provider: "duckduckgo", timeoutMs };
}

async function searchTavily(
  fetchImpl: typeof fetch,
  apiKey: string,
  query: string,
  count: number,
  allowedDomains: string[] | undefined,
  blockedDomains: string[] | undefined,
  signal: AbortSignal,
): Promise<WebSearchResult[]> {
  const body: Record<string, unknown> = {
    api_key: apiKey,
    query,
    max_results: count,
  };
  if (allowedDomains?.length) body.include_domains = allowedDomains;
  if (blockedDomains?.length) body.exclude_domains = blockedDomains;

  const res = await fetchImpl("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(`Tavily returned HTTP ${res.status}`);
  const json = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string; snippet?: string }> };
  return (json.results ?? [])
    .filter((r) => typeof r.url === "string" && r.url.trim().length > 0)
    .map((r) => ({
      title: (r.title ?? r.url ?? "").trim(),
      url: r.url!.trim(),
      snippet: (r.content ?? r.snippet ?? "").trim(),
    }));
}

async function searchBrave(
  fetchImpl: typeof fetch,
  apiKey: string,
  query: string,
  count: number,
  signal: AbortSignal,
): Promise<WebSearchResult[]> {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(count));

  const res = await fetchImpl(url.toString(), {
    method: "GET",
    headers: {
      "X-Subscription-Token": apiKey,
      accept: "application/json",
    },
    signal,
  });
  if (!res.ok) throw new Error(`Brave returned HTTP ${res.status}`);
  const json = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return (json.web?.results ?? [])
    .filter((r) => typeof r.url === "string" && r.url.trim().length > 0)
    .map((r) => ({
      title: (r.title ?? r.url ?? "").trim(),
      url: r.url!.trim(),
      snippet: (r.description ?? "").trim(),
    }));
}

async function searchSerper(
  fetchImpl: typeof fetch,
  apiKey: string,
  query: string,
  count: number,
  signal: AbortSignal,
): Promise<WebSearchResult[]> {
  const res = await fetchImpl("https://google.serper.dev/search", {
    method: "POST",
    headers: {
      "X-API-KEY": apiKey,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ q: query, num: count }),
    signal,
  });
  if (!res.ok) throw new Error(`Serper returned HTTP ${res.status}`);
  const json = (await res.json()) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string }>;
  };
  return (json.organic ?? [])
    .filter((r) => typeof r.link === "string" && r.link.trim().length > 0)
    .map((r) => ({
      title: (r.title ?? r.link ?? "").trim(),
      url: r.link!.trim(),
      snippet: (r.snippet ?? "").trim(),
    }));
}

interface SearxngResponse {
  results?: Array<{ title?: string; url?: string; content?: string }>;
  unresponsive_engines?: unknown;
}

async function searchSearxng(
  fetchImpl: typeof fetch,
  baseUrl: string,
  query: string,
  apiKey: string | undefined,
  signal: AbortSignal,
): Promise<WebSearchResult[]> {
  const endpoint = new URL(`${baseUrl.trim().replace(/\/+$/, "")}/search`);
  endpoint.searchParams.set("q", query);
  endpoint.searchParams.set("format", "json");

  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": "Mozilla/5.0 (compatible; rigwell-search/0.1)",
  };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  const res = await fetchImpl(endpoint.toString(), { method: "GET", headers, signal });
  if (!res.ok) throw new Error(`SearXNG returned HTTP ${res.status}`);
  const text = await res.text();
  let json: SearxngResponse;
  try {
    json = JSON.parse(text) as SearxngResponse;
  } catch {
    throw new Error("SearXNG returned a non-JSON response (check baseUrl and JSON format support)");
  }
  const results = (Array.isArray(json.results) ? json.results : [])
    .filter((r) => typeof r.url === "string" && r.url.trim().length > 0)
    .map((r) => ({
      title: (r.title ?? r.url ?? "").trim(),
      url: r.url!.trim(),
      snippet: (r.content ?? "").trim(),
    }));
  if (results.length === 0 && Array.isArray(json.unresponsive_engines)) {
    const down = json.unresponsive_engines
      .filter((entry): entry is [string, string] => Array.isArray(entry) && entry.length >= 2)
      .map(([engine, reason]) => `${engine}: ${reason}`)
      .join(", ");
    if (down) throw new Error(`SearXNG engines unavailable (${down})`);
  }
  return results;
}

function unwrapDdgUrl(rawHref: string): string {
  const decoded = decodeEntities(rawHref.trim());
  try {
    const parsed = decoded.startsWith("//") ? new URL(`https:${decoded}`) : new URL(decoded, "https://duckduckgo.com");
    const uddg = parsed.searchParams.get("uddg");
    if (uddg) return uddg;
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.toString();
  } catch {
    // Fall through
  }
  return decoded;
}

function parseDdgHtml(html: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const linkRe = /<a\b[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<(?:a|div|span)\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/gi;

  const links: Array<{ url: string; title: string; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    const url = unwrapDdgUrl(m[1]!);
    const title = stripTags(m[2]!);
    if (url && /^https?:\/\//i.test(url)) {
      links.push({ url, title: title || url, index: m.index });
    }
  }

  const snippets: Array<{ text: string; index: number }> = [];
  while ((m = snippetRe.exec(html)) !== null) {
    snippets.push({ text: stripTags(m[1]!), index: m.index });
  }

  for (let i = 0; i < links.length; i++) {
    const cur = links[i]!;
    const nextIdx = links[i + 1]?.index ?? Infinity;
    const snip = snippets.find((s) => s.index > cur.index && s.index < nextIdx);
    results.push({ title: cur.title, url: cur.url, snippet: snip?.text ?? "" });
  }
  return results;
}

interface DdgTopic {
  FirstURL?: string;
  Text?: string;
  Topics?: DdgTopic[];
}

function collectDdgTopics(topics: DdgTopic[] | undefined, out: WebSearchResult[]) {
  if (!Array.isArray(topics)) return;
  for (const t of topics) {
    if (t.FirstURL && t.Text) {
      const idx = t.Text.indexOf(" - ");
      const title = idx > 0 ? t.Text.slice(0, idx).trim() : t.Text.slice(0, 80).trim();
      const snippet = idx > 0 ? t.Text.slice(idx + 3).trim() : t.Text.trim();
      out.push({ title, url: t.FirstURL, snippet });
    }
    if (Array.isArray(t.Topics)) collectDdgTopics(t.Topics, out);
  }
}

async function searchDuckDuckGo(
  fetchImpl: typeof fetch,
  query: string,
  signal: AbortSignal,
): Promise<WebSearchResult[]> {
  try {
    const htmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetchImpl(htmlUrl, {
      method: "GET",
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; rigwell-search/0.1)",
        accept: "text/html,application/xhtml+xml",
      },
      signal,
    });
    if (res.ok) {
      const html = await res.text();
      const parsed = parseDdgHtml(html);
      if (parsed.length > 0) return parsed;
    }
  } catch (e) {
    if (signal.aborted) throw e;
    // Fall through to Instant Answer API
  }

  const instantUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const res = await fetchImpl(instantUrl, {
    method: "GET",
    headers: { accept: "application/json", "user-agent": "rigwell-search/0.1" },
    signal,
  });
  if (!res.ok) throw new Error(`DuckDuckGo returned HTTP ${res.status}`);
  const json = (await res.json()) as {
    Heading?: string;
    AbstractText?: string;
    AbstractURL?: string;
    RelatedTopics?: DdgTopic[];
  };
  const out: WebSearchResult[] = [];
  if (json.AbstractURL && (json.AbstractText || json.Heading)) {
    out.push({
      title: (json.Heading || json.AbstractURL).trim(),
      url: json.AbstractURL.trim(),
      snippet: (json.AbstractText ?? "").trim(),
    });
  }
  collectDdgTopics(json.RelatedTopics, out);
  return out;
}

function formatMarkdown(payload: WebSearchPayload): string {
  const header = `WebSearch (${JSON.stringify(payload.query)}) via ${payload.provider} — ${payload.results.length} result${payload.results.length === 1 ? "" : "s"}`;
  if (payload.results.length === 0) {
    return `${header}\n\nNo results found.`;
  }
  const lines = payload.results.map((r, i) => {
    const title = r.title.replace(/[\r\n]+/g, " ").trim() || r.url;
    const snip = r.snippet.replace(/[\r\n]+/g, " ").trim();
    return snip ? `${i + 1}. [${title}](${r.url})\n   ${snip}` : `${i + 1}. [${title}](${r.url})`;
  });
  return `${header}\n\n${lines.join("\n\n")}`;
}

function stringArrayArg(input: Record<string, unknown>, key: string): string[] | undefined | null {
  const val = input[key];
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || !val.every((x) => typeof x === "string")) return null;
  return val.map((x) => x.trim()).filter(Boolean);
}

export const WEB_SEARCH_DESC =
  "Searches the web and returns structured results (title, url, snippet).\n" +
  "- query: search query text.\n" +
  `- maxResults: number of results to return (default ${WEB_SEARCH_DEFAULT_RESULTS}, max ${WEB_SEARCH_MAX_RESULTS}).\n` +
  "- allowedDomains / blockedDomains: optional domain filters.\n" +
  "- Uses configured provider (tavily, brave, serper, searxng) when set, otherwise DuckDuckGo.\n" +
  "- Read-only network search; asks for approval at autonomy off.";

export function createWebSearchTool(opts?: { fetchImpl?: typeof fetch; config?: WebSearchConfig }): Tool {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  return {
    name: "WebSearch",
    description: WEB_SEARCH_DESC,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query." },
        maxResults: {
          type: "integer",
          minimum: 1,
          maximum: WEB_SEARCH_MAX_RESULTS,
          description: `Maximum results to return (default ${WEB_SEARCH_DEFAULT_RESULTS}, max ${WEB_SEARCH_MAX_RESULTS}).`,
        },
        allowedDomains: {
          type: "array",
          items: { type: "string" },
          description: "Only include results from these domains (e.g. ['docs.bun.sh', 'github.com']).",
        },
        blockedDomains: {
          type: "array",
          items: { type: "string" },
          description: "Exclude results from these domains.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    category: "read",
    async run(input, ctx) {
      const query = strArg(input, "query")?.trim();
      if (!query) return fail("query is required.");

      const rawMax = intArg(input, "maxResults");
      const maxResults = Math.min(WEB_SEARCH_MAX_RESULTS, Math.max(1, rawMax ?? WEB_SEARCH_DEFAULT_RESULTS));

      const allowedDomains = stringArrayArg(input, "allowedDomains");
      if (allowedDomains === null) return fail("allowedDomains must be an array of strings.");
      const blockedDomains = stringArrayArg(input, "blockedDomains");
      if (blockedDomains === null) return fail("blockedDomains must be an array of strings.");

      const { provider, apiKey, baseUrl, timeoutMs } = resolveProviderConfig(ctx.cwd, opts?.config);
      if (provider === "searxng" && !baseUrl) {
        return fail('WebSearch provider "searxng" requires a baseUrl (set webSearch.baseUrl or SEARXNG_BASE_URL).');
      }
      if (provider !== "duckduckgo" && provider !== "searxng" && !apiKey) {
        return fail(`WebSearch provider "${provider}" requires an API key.`);
      }

      const fetchCount =
        allowedDomains?.length || blockedDomains?.length
          ? Math.min(WEB_SEARCH_MAX_RESULTS, Math.max(maxResults * 2, 10))
          : maxResults;

      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      const onAbort = () => ac.abort();
      ctx.signal.addEventListener("abort", onAbort, { once: true });

      try {
        let rawResults: WebSearchResult[];
        switch (provider) {
          case "tavily":
            rawResults = await searchTavily(fetchImpl, apiKey!, query, fetchCount, allowedDomains, blockedDomains, ac.signal);
            break;
          case "brave":
            rawResults = await searchBrave(fetchImpl, apiKey!, query, fetchCount, ac.signal);
            break;
          case "serper":
            rawResults = await searchSerper(fetchImpl, apiKey!, query, fetchCount, ac.signal);
            break;
          case "duckduckgo":
            rawResults = await searchDuckDuckGo(fetchImpl, query, ac.signal);
            break;
          case "searxng":
            rawResults = await searchSearxng(fetchImpl, baseUrl!, query, apiKey, ac.signal);
            break;
        }

        const filtered = filterResultsByDomain(rawResults, allowedDomains, blockedDomains).slice(0, maxResults);
        const payload: WebSearchPayload = { query, provider, results: filtered };
        return {
          content: formatMarkdown(payload),
          data: payload,
        };
      } catch (e) {
        if (ctx.signal.aborted) return fail("WebSearch was stopped.");
        if (ac.signal.aborted) return fail(`WebSearch timed out after ${timeoutMs / 1000} seconds.`);
        return fail(`WebSearch failed (${provider}): ${(e as Error)?.message ?? String(e)}`);
      } finally {
        clearTimeout(timer);
        ctx.signal.removeEventListener("abort", onAbort);
      }
    },
  };
}
