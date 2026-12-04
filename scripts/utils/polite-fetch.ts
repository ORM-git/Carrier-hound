/**
 * Polite Fetcher with domain rate limiting, timeout, retries, and robots.txt compliance.
 */

import { withJitter } from "../../src/lib/reliability/jitter";
import { captureRawBody, rawCaptureActive } from "./rawSnapshotCapture";

const USER_AGENT = 'CareerMonkeBot/1.0';
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_RETRIES = 2;
const MIN_DOMAIN_INTERVAL_MS = 1000; // 1 request per second per domain

// Track timestamp of last request per domain (keyed on registrable domain)
export const lastRequestByDomain = new Map<string, number>();

// Cache robots.txt disallow rules per registrable domain
export const robotsCache = new Map<string, string[]>();

// Known registrable domains for ATS platforms and public sources
export const KNOWN_REGISTRABLE_DOMAINS = [
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'breezy.hr',
  'recruitee.com',
  'teamtailor.com',
  'personio.de',
  'personio.com',
  'bamboohr.com',
  'workable.com',
  'smartrecruiters.com',
  'join.com',
  'commoncrawl.org',
  'githubusercontent.com',
];

/**
 * Extracts the registrable domain (eTLD+1) for rate-limiting and robots caching.
 * Ensures all subdomains of an ATS share the 1 req/s pacing lock and robots rules.
 */
export function getRegistrableDomain(hostname: string): string {
  if (!hostname || typeof hostname !== 'string') return '';
  const cleanHost = hostname.trim().toLowerCase();

  for (const kd of KNOWN_REGISTRABLE_DOMAINS) {
    if (cleanHost === kd || cleanHost.endsWith(`.${kd}`)) {
      return kd;
    }
  }

  const parts = cleanHost.split('.');
  if (parts.length <= 2) {
    return cleanHost;
  }
  return parts.slice(-2).join('.');
}

// Explicitly banned scrapable domains (as requested)
const FORBIDDEN_DOMAINS = [
  'linkedin.com',
  'indeed.com',
  'naukri.com',
  'jobright.ai',
  'jobright.com',
  'glassdoor.com',
  'workday.com',
  'myworkdayjobs.com',
  'ziprecruiter.com',
  'jobspy',
];

/**
 * Sleeps for specified milliseconds.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Each domain has one FIFO tail. Register it synchronously before yielding so
// concurrent callers cannot all read the same last-start timestamp and wake
// together. Settled tails are removed; a rejected wait never poisons the queue.
const domainThrottleTails = new Map<string, Promise<void>>();

/** Serializes request starts within this process, independently per domain. */
export async function throttleDomain(hostnameOrDomain: string, intervalMs = MIN_DOMAIN_INTERVAL_MS): Promise<void> {
  if (!Number.isFinite(intervalMs) || intervalMs < 0 || intervalMs > 60_000) {
    throw new Error('Invalid throttle interval (expected 0..60000 milliseconds)');
  }
  const regDomain = getRegistrableDomain(hostnameOrDomain) || hostnameOrDomain;
  const previous = domainThrottleTails.get(regDomain) || Promise.resolve();
  const turn = previous.catch(() => undefined).then(async () => {
    const last = lastRequestByDomain.get(regDomain);
    if (last !== undefined) {
      // Re-check after each timer: delayed scheduling or wall-clock movement
      // must not allow the next queued caller to start beside this one.
      let remaining = intervalMs - (Date.now() - last);
      while (remaining > 0) {
        await sleep(Math.min(remaining, 60_000));
        remaining = intervalMs - (Date.now() - last);
      }
    }
    lastRequestByDomain.set(regDomain, Date.now());
  });
  domainThrottleTails.set(regDomain, turn);
  try {
    await turn;
  } finally {
    if (domainThrottleTails.get(regDomain) === turn) domainThrottleTails.delete(regDomain);
  }
}

/**
 * Checks if target URL domain is strictly forbidden.
 */
export function isForbiddenDomain(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return FORBIDDEN_DOMAINS.some(
      (banned) => hostname === banned || hostname.endsWith(`.${banned}`) || hostname.includes(banned)
    );
  } catch {
    return false;
  }
}

// Hosts whose own robots.txt governs them. The registrable domain's robots.txt belongs to a
// different property (rippling.com marketing site disallows /api, ats.rippling.com does not; customer career sites;
// iCIMS tenants such as careers-gale disallow everything).
const ROBOTS_OWN_HOSTS = new Set([
  'ats.rippling.com',
  'careers-here.icims.com',
  'externalsp-spplus.icims.com',
  'jobs.atos.net',
  'jobs.heromotocorp.com',
  'careers.payu.in',
  'jobs.volvogroup.com',
  'jobs.mahindracareers.com',
  'ebwg.fa.us2.oraclecloud.com',
  'egug.fa.us2.oraclecloud.com',
  'eofd.fa.us6.oraclecloud.com',
  'eofe.fa.us2.oraclecloud.com',
  'fa-escq-saasfaprod1.fa.ocs.oraclecloud.com',
  'fa-etvl-saasfaprod1.fa.ocs.oraclecloud.com',
  'fa-ewjt-saasfaprod1.fa.ocs.oraclecloud.com',
  'iabgcp.fa.ocs.oraclecloud.com',
  'iablcp.fa.ocs.oraclecloud.com',
  'ibqbjb.fa.ocs.oraclecloud.com',
]);

/**
 * Inspects registrable domain robots.txt for disallow rules matching User-Agent or *.
 */
export async function isAllowedByRobotsTxt(url: string): Promise<boolean> {
  try {
    const parsedUrl = new URL(url);
    const host = parsedUrl.hostname.toLowerCase();
    const domainKey = ROBOTS_OWN_HOSTS.has(host) ? host : getRegistrableDomain(parsedUrl.hostname);
    const pathname = parsedUrl.pathname;

    if (!robotsCache.has(domainKey)) {
      try {
        const robotsUrl = `https://${domainKey}/robots.txt`;
        const res = await fetch(robotsUrl, {
          headers: { 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(6000),
        });

        if (res.ok) {
          const body = await res.text();
          const disallowedPaths: string[] = [];
          const lines = body.split('\n').map((l) => l.trim());
          let appliesToUs = false;

          for (const line of lines) {
            if (/^User-agent:\s*(CareerMonkeBot|\*)/i.test(line)) {
              appliesToUs = true;
            } else if (/^User-agent:/i.test(line)) {
              appliesToUs = false;
            } else if (appliesToUs && /^Disallow:\s*(.*)/i.test(line)) {
              const match = line.match(/^Disallow:\s*(.*)/i);
              const path = match ? match[1].trim() : '';
              if (path) disallowedPaths.push(path);
            }
          }
          robotsCache.set(domainKey, disallowedPaths);
        } else {
          // If 404 or not found, robots.txt doesn't disallow
          robotsCache.set(domainKey, []);
        }
      } catch {
        robotsCache.set(domainKey, []);
      }
    }

    const disallows = robotsCache.get(domainKey) || [];
    for (const disallow of disallows) {
      if (disallow === '/') return false;
      if (pathname.startsWith(disallow)) return false;
    }

    return true;
  } catch {
    return true;
  }
}

export interface PoliteFetchOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
  skipRobotsCheck?: boolean;
  rateLimitMs?: number;
}

/**
 * Performs a polite HTTP request with rate limiting, retries, and robots.txt enforcement.
 */
export async function politeFetch(url: string, options: PoliteFetchOptions = {}): Promise<Response> {
  if (isForbiddenDomain(url)) {
    throw new Error(`Scraping forbidden for target domain: ${url}`);
  }

  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retries = MAX_RETRIES,
    skipRobotsCheck = false,
    rateLimitMs,
    headers = {},
    ...rest
  } = options;

  if (!skipRobotsCheck) {
    const allowed = await isAllowedByRobotsTxt(url);
    if (!allowed) {
      throw new Error(`Access disallowed by robots.txt: ${url}`);
    }
  }

  const parsedUrl = new URL(url);
  const regDomain = getRegistrableDomain(parsedUrl.hostname) || parsedUrl.hostname;
  let attempt = 0;
  let lastError: Error | null = null;

  while (attempt <= retries) {
    await throttleDomain(regDomain, rateLimitMs || MIN_DOMAIN_INTERVAL_MS);

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      const response = await fetch(url, {
        ...rest,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json, text/xml, application/xml, text/plain, */*',
          ...headers,
        },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      // Handle 429 Too Many Requests with retry
      if (response.status === 429 && attempt < retries) {
        attempt++;
        const retryAfter = response.headers.get('Retry-After');
        const waitMs = retryAfter ? parseInt(retryAfter, 10) * 1000 : withJitter(2000 * Math.pow(2, attempt));
        console.warn(`[politeFetch] 429 received from ${parsedUrl.hostname}. Retrying in ${waitMs}ms...`);
        await sleep(waitMs);
        continue;
      }

      if (!response.ok) {
        throw new Error(`HTTP error ${response.status} (${response.statusText}) for ${url}`);
      }

      return response;
    } catch (err: any) {
      lastError = err;
      attempt++;
      if (attempt <= retries) {
        const backoffMs = withJitter(1500 * Math.pow(2, attempt - 1));
        console.warn(
          `[politeFetch] Attempt ${attempt} failed for ${url} (${err.message}). Retrying in ${backoffMs}ms...`
        );
        await sleep(backoffMs);
      }
    }
  }

  throw lastError || new Error(`Failed to fetch ${url} after ${retries + 1} attempts`);
}

/**
 * Convenient wrapper to fetch and parse JSON with politeFetch.
 */
export async function politeFetchJson<T>(url: string, options?: PoliteFetchOptions): Promise<T> {
  const res = await politeFetch(url, options);
  if (!rawCaptureActive()) return (await res.json()) as T; // snapshots off: unchanged path
  const body = await readCapturedBody(res, url);
  return JSON.parse(new TextDecoder().decode(body)) as T;
}

/** Row 25: keeps the exact response bytes for a raw snapshot (body, response URL and Content-Type only). */
async function readCapturedBody(res: Response, url: string): Promise<Uint8Array> {
  const body = new Uint8Array(await res.arrayBuffer());
  captureRawBody(res.url || url, res.headers.get("content-type"), body);
  return body;
}

/**
 * Convenient wrapper to fetch raw text/XML with politeFetch.
 */
export async function politeFetchText(url: string, options?: PoliteFetchOptions): Promise<string> {
  const res = await politeFetch(url, options);
  if (!rawCaptureActive()) return await res.text(); // snapshots off: unchanged path
  return new TextDecoder().decode(await readCapturedBody(res, url));
}
