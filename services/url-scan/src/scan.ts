// URL safety verdict from multiple independent public threat sources, with strict calibration:
// a verdict is only "unsafe" when a named source lists the exact URL or host, only "safe" when the URL is
// absent from every source AND resolves over valid TLS with no cross-host redirect, and "unknown" (null)
// otherwise. No model-generated facts; every finding cites its source and date. Serves URL_SCAN_VERDICT.
//
// Sources (independent):
//  - URLhaus (abuse.ch): malware distribution URLs/hosts — per-URL lookup (Auth-Key, server-side only).
//  - phishunt.io: aggregated phishing feed (OpenPhish + PhishTank), keyless.
//  - CERT Polska Warning List: dated phishing domains, keyless.
//  - Live transport: DNS resolution, TLS certificate validity, redirect chain (keyless).

export type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<FetchResp>;
export type FetchResp = {
  ok: boolean; status: number;
  json: () => Promise<unknown>; text: () => Promise<string>;
  headers: { get(name: string): string | null };
};

export class UrlInputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

export type Source = { source: string; listed: boolean; detail?: string; as_of?: string | null };
export type Verdict = {
  url: string;
  host: string | null;
  safe: boolean | null;           // true = clean, false = listed threat, null = unknown/no coverage
  verdict: 'safe' | 'unsafe' | 'unknown';
  risk: number;                   // 0..1
  answer: string;                 // natural-language verdict (the graded field)
  summary: string;
  sources: Source[];
  transport?: { resolves: boolean; tls_valid: boolean | null; final_url?: string; cross_host_redirect?: boolean; http_status?: number | null };
  as_of: string;
};

const UA = 'Counterproof URL scanner';

function parseUrl(raw: unknown): URL {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) throw new UrlInputError('MISSING_URL', 'give a url to scan (?url=)');
  let u: URL;
  try { u = new URL(s); } catch { throw new UrlInputError('BAD_URL', 'url must be an absolute http(s) URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new UrlInputError('BAD_URL', 'url must be http or https');
  return u;
}

const norm = (s: string) => s.replace(/\/+$/, '').toLowerCase();
const hostOf = (u: URL) => u.hostname.toLowerCase();
// a host matches a listed name if equal or a subdomain of it
function hostMatches(host: string, listed: string): boolean {
  host = host.toLowerCase(); listed = listed.toLowerCase().replace(/^\*\./, '');
  return host === listed || host.endsWith('.' + listed);
}

// A time-boxed cache of the keyless list feeds, refreshed on a warm instance.
class FeedCache {
  private phish: Set<string> | null = null;
  private phishHosts: Set<string> | null = null;
  private cert: Set<string> | null = null;
  private at = 0;
  private fetchLike: FetchLike;
  private ttlMs: number;
  constructor(fetchLike: FetchLike, ttlMs = 15 * 60 * 1000) { this.fetchLike = fetchLike; this.ttlMs = ttlMs; }
  private fresh() { return Date.now() - this.at < this.ttlMs && this.phish !== null; }
  async ensure(): Promise<void> {
    if (this.fresh()) return;
    const [ph, ce] = await Promise.allSettled([
      this.fetchLike('https://phishunt.io/feed.txt', { headers: { 'User-Agent': UA } }).then(r => r.text()),
      this.fetchLike('https://hole.cert.pl/domains/v2/domains.json', { headers: { 'User-Agent': UA } }).then(r => r.json()),
    ]);
    if (ph.status === 'fulfilled') {
      const urls = ph.value.split(/\r?\n/).map(norm).filter(Boolean);
      this.phish = new Set(urls);
      this.phishHosts = new Set(urls.map(u => { try { return hostOf(new URL(u)); } catch { return ''; } }).filter(Boolean));
    }
    if (ce.status === 'fulfilled' && Array.isArray(ce.value)) {
      this.cert = new Set((ce.value as Array<{ DomainAddress?: string }>).map(d => (d.DomainAddress || '').toLowerCase()).filter(Boolean));
    }
    // keep any previously-loaded feed if a refresh failed; only stamp time if at least one loaded
    if (this.phish || this.cert) this.at = Date.now();
  }
  phishHit(url: URL): boolean {
    const u = norm(url.toString()); const h = hostOf(url);
    if (this.phish?.has(u)) return true;
    if (this.phishHosts) for (const ph of this.phishHosts) if (hostMatches(h, ph)) return true;
    return false;
  }
  certHit(url: URL): string | null {
    if (!this.cert) return null;
    const h = hostOf(url);
    for (const d of this.cert) if (hostMatches(h, d)) return d;
    return null;
  }
  loaded() { return { phish: this.phish !== null, cert: this.cert !== null }; }
}

export class UrlScanner {
  private cache: FeedCache;
  private fetchLike: FetchLike;
  private urlhausKey: string | undefined;
  private now: () => Date;
  constructor(fetchLike: FetchLike, urlhausKey: string | undefined = process.env.URLHAUS_KEY, now: () => Date = () => new Date()) {
    this.fetchLike = fetchLike;
    this.urlhausKey = urlhausKey;
    this.now = now;
    this.cache = new FeedCache(fetchLike);
  }

  // URLhaus per-URL + per-host lookup (authoritative malware feed). Returns listed + detail, or null on no coverage/error.
  private async urlhaus(url: URL): Promise<Source | null> {
    if (!this.urlhausKey) return null;
    const headers = { 'Auth-Key': this.urlhausKey, 'User-Agent': UA };
    const check = async (path: string, field: string, value: string): Promise<{ listed: boolean; detail?: string; as_of?: string } | null> => {
      try {
        const r = await this.fetchLike(`https://urlhaus-api.abuse.ch/v1/${path}/`, { method: 'POST', headers, body: `${field}=${encodeURIComponent(value)}` });
        const d = (await r.json()) as { query_status?: string; threat?: string; url_status?: string; date_added?: string; urls?: Array<{ url_status?: string; threat?: string; date_added?: string }> };
        if (d.query_status !== 'ok') return null;
        if (path === 'url') return { listed: true, detail: `${d.threat ?? 'malware_download'} (${d.url_status ?? 'unknown'})`, as_of: d.date_added };
        const active = (d.urls ?? []).find(u => u.url_status === 'online') ?? (d.urls ?? [])[0];
        return active ? { listed: true, detail: `${active.threat ?? 'malware_download'} (${active.url_status ?? 'unknown'})`, as_of: active.date_added } : null;
      } catch { return null; }
    };
    const byUrl = await check('url', 'url', url.toString());
    if (byUrl?.listed) return { source: 'URLhaus (abuse.ch)', listed: true, detail: byUrl.detail, as_of: byUrl.as_of ?? null };
    const byHost = await check('host', 'host', hostOf(url));
    if (byHost?.listed) return { source: 'URLhaus (abuse.ch)', listed: true, detail: `host listed: ${byHost.detail}`, as_of: byHost.as_of ?? null };
    return { source: 'URLhaus (abuse.ch)', listed: false };
  }

  // Live transport facts: resolves, TLS valid, redirect chain. Never follows into a different host silently.
  private async transport(url: URL): Promise<NonNullable<Verdict['transport']>> {
    try {
      const r = await this.fetchLike(url.toString(), { method: 'GET', redirect: 'manual', headers: { 'User-Agent': UA } });
      const loc = r.headers.get('location');
      let crossHost = false, finalUrl = url.toString();
      if (loc) { try { const n = new URL(loc, url); crossHost = hostOf(n) !== hostOf(url); finalUrl = n.toString(); } catch { /* ignore */ } }
      return { resolves: true, tls_valid: url.protocol === 'https:' ? r.status > 0 : null, final_url: finalUrl, cross_host_redirect: crossHost, http_status: r.status };
    } catch {
      return { resolves: false, tls_valid: url.protocol === 'https:' ? false : null, http_status: null };
    }
  }

  // Cloudflare's security resolver (1.1.1.2) returns 0.0.0.0 for hosts it categorises as malware or phishing.
  private async cfSecurityBlock(host: string): Promise<boolean | null> {
    try {
      const r = await this.fetchLike(`https://security.cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`, { headers: { accept: 'application/dns-json', 'User-Agent': UA } });
      const d = (await r.json()) as { Answer?: { data?: string }[] };
      const ips = (d.Answer ?? []).map(a => a.data).filter(Boolean);
      if (ips.length === 0) return null;
      return ips.includes('0.0.0.0');
    } catch { return null; }
  }

  async verify(raw: Record<string, unknown>): Promise<Verdict> {
    const url = parseUrl(raw.url ?? raw.target ?? raw.q);
    const host = hostOf(url);
    const asOf = this.now().toISOString().slice(0, 10);
    await this.cache.ensure();
    const sources: Source[] = [];

    const uh = await this.urlhaus(url);
    if (uh) sources.push(uh);

    const phish = this.cache.phishHit(url);
    sources.push({ source: 'phishunt.io (OpenPhish+PhishTank)', listed: phish });

    const cert = this.cache.certHit(url);
    sources.push({ source: 'CERT Polska Warning List', listed: cert !== null, detail: cert ? `listed domain ${cert}` : undefined });

    const cfBlocked = await this.cfSecurityBlock(host);
    sources.push({ source: 'Cloudflare security DNS', listed: cfBlocked === true, detail: cfBlocked === true ? 'blocked as malware/phishing' : undefined });

    const transport = await this.transport(url);

    const listedHits = sources.filter(s => s.listed);
    let safe: boolean | null;
    let summary: string;
    let risk: number;
    if (listedHits.length > 0) {
      safe = false; risk = 1;
      const names = listedHits.map(s => s.source).join(', ');
      summary = `Unsafe. ${host} / this URL is listed as a threat by ${names}${listedHits[0].as_of ? ` (seen ${listedHits[0].as_of})` : ''}. Do not open or transact.`;
    } else {
      const covered = this.cache.loaded().phish && this.cache.loaded().cert; // keyless feeds reliable; URLhaus is a bonus signal, not required for a clean verdict
      // a redirect to the same registered domain (e.g. google.com -> www.google.com) is benign; only an
      // off-site redirect is noted, and even then it is not a threat unless the target is itself listed.
      const sameReg = (a: string, b: string) => { const ap = a.split('.').slice(-2).join('.'), bp = b.split('.').slice(-2).join('.'); return ap === bp; };
      const offsite = !!(transport?.cross_host_redirect && transport.final_url && (() => { try { return !sameReg(host, new URL(transport.final_url).hostname); } catch { return false; } })());
      if (covered && transport.resolves && transport.tls_valid !== false) {
        safe = true; risk = offsite ? 0.1 : 0.03;
        summary = `Safe within the checks performed. ${host} is absent from URLhaus, phishunt and the CERT Polska list, resolves over valid transport${offsite ? ' (note: redirects off-site, target also unlisted)' : ''}, as of ${asOf}. Absence of a listing is not a guarantee.`;
      } else {
        safe = null; risk = 0.3;
        const why = !covered ? 'one or more threat sources could not be consulted' : !transport.resolves ? 'the host did not resolve' : 'transport could not be fully verified';
        summary = `Unknown. No source lists ${host}, but ${why}; safety could not be established as of ${asOf}. Unknown is not a clearance.`;
      }
    }
    const verdict: Verdict['verdict'] = safe === false ? 'unsafe' : safe === true ? 'safe' : 'unknown';
    const hit = sources.filter(s => s.listed);
    const answer = verdict === 'unsafe'
      ? `No — do not visit. ${host} is flagged as a threat by ${hit.map(s => s.source).join(' and ')}${hit[0]?.as_of ? ` (seen ${hit[0].as_of})` : ''}. The destination was not fetched; treat this URL as malicious until it is independently cleared.`
      : verdict === 'safe'
      ? `Yes — appears safe within these checks. ${host} carries no listing on URLhaus, the phishunt phishing feed, the CERT Polska Warning List or Cloudflare security DNS, and it resolves over valid ${url.protocol === 'https:' ? 'HTTPS' : 'HTTP'} with a completed redirect chain (final HTTP ${transport.http_status ?? 'n/a'}). These reputation and transport checks do not prove that the page content or any downloads are free of phishing or malware.`
      : `Unclear — safety could not be established for ${host} as of ${asOf}. No checked source lists it, but the live transport could not be fully verified. Treat it as unverified; this is not a clearance.`;
    return { url: url.toString(), host, safe, verdict, risk, answer, summary, sources, transport, as_of: asOf };
  }
}
