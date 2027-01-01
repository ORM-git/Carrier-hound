import { emptyEnv } from "@/lib/api/envCheck";
import { isMaskedCompany } from "./radarCompanies";

/**
 * Caps jobs per company (maxPerCompany in any visible topWindow).
 * Prevents mass postings from one employer from flooding the recommended list.
 *
 * Cap key priority: companyGroupId (opaque keyed hash sent to guests/free users instead of the real
 * company_id), then company_id/companyId (Pro responses and server-side rows), then the company name
 * when it is revealed. This identifies unrevealed companies ("Verified Employer") without leaking names or ids.
 *
 * Never drops jobs: always returns topItems plus deferredItems.
 */
export function capJobsPerCompany<
  T extends {
    company?: string | null;
    company_id?: string | null;
    companyId?: string | null;
    companyGroupId?: string | null;
  }
>(
  jobs: T[],
  maxPerCompany: number = 3,
  topWindow: number = 30
): T[] {
  if (!Array.isArray(jobs) || jobs.length === 0) return jobs;

  const topItems: T[] = [];
  const deferredItems: T[] = [];
  const companyCounts = new Map<string, number>();

  for (const job of jobs) {
    const rawCompanyId = (job.companyGroupId || job.company_id || job.companyId || "").trim();
    const rawCompanyName = (job.company || "").trim();

    // Priority 1: companyGroupId, then company_id, as the cap key
    let compKey = rawCompanyId.toLowerCase();
    // Priority 2: company name fallback only when real name is revealed
    if (
      !compKey &&
      rawCompanyName &&
      !isMaskedCompany(rawCompanyName) &&
      rawCompanyName.toLowerCase() !== "confidential employer"
    ) {
      compKey = rawCompanyName.toLowerCase();
    }

    // If neither company_id nor a real company name is available, place directly
    if (!compKey) {
      if (topItems.length < topWindow) {
        topItems.push(job);
      } else {
        deferredItems.push(job);
      }
      continue;
    }

    const currentCount = companyCounts.get(compKey) || 0;
    if (currentCount < maxPerCompany && topItems.length < topWindow) {
      companyCounts.set(compKey, currentCount + 1);
      topItems.push(job);
    } else {
      deferredItems.push(job);
    }
  }

  // Never drop jobs: always return topItems plus deferredItems
  return [...topItems, ...deferredItems];
}

/**
 * The cap key a row is counted under, or "" when the row has none.
 *
 * Priority: companyGroupId (the opaque keyed hash guests and Free readers get instead of the real company_id), then
 * company_id/companyId, then the company name when a real one is revealed. A row with no key at all is never counted
 * and never dropped - it is served exactly as it is today.
 */
export function companyCapKey(job: {
  company?: string | null;
  company_id?: string | null;
  companyId?: string | null;
  companyGroupId?: string | null;
}): string {
  const rawCompanyId = (job.companyGroupId || job.company_id || job.companyId || "").trim();
  if (rawCompanyId) return rawCompanyId.toLowerCase();
  const rawCompanyName = (job.company || "").trim();
  if (
    rawCompanyName &&
    !isMaskedCompany(rawCompanyName) &&
    rawCompanyName.toLowerCase() !== "confidential employer"
  ) {
    return rawCompanyName.toLowerCase();
  }
  return "";
}

/**
 * The cap as a FILTER over one page, with backfill, instead of a reorder of a window.
 *
 * capJobsPerCompany keeps the first `maxPerCompany` rows of a company and moves the rest to the back of the list,
 * which holds a page of 25 under the cap only because its topWindow (30) is wider than the page. A page composed
 * further down a walk - a keyset continuation, a rung, a tail - was never passed through it at all, and measured live
 * on build 31d12b88 one employer's bulk import took 17 of 25 rows on page 3.
 *
 * So: walk the composed rows in their own order, keep a running count per company key, and drop a row whose company
 * has already taken its share. Rows with no key are always kept. The page is the first `pageSize` survivors, and
 * `hasMore` says whether the capped set continues past them - which is what hasNextPage has to answer, because a
 * promise of another page has to be a promise about rows that will be served.
 *
 * This function only drops. The promise is "at most maxPerCompany of this employer on a page", so a caller that walks a
 * reader's own filters has to serve the dropped rows on later pages, under the same limit, or they are lost (row 271).
 */
export function capJobsPerCompanyPage<T extends {
  company?: string | null;
  company_id?: string | null;
  companyId?: string | null;
  companyGroupId?: string | null;
}>(jobs: T[], maxPerCompany: number = 3, pageSize: number = 25): { page: T[]; hasMore: boolean } {
  if (!Array.isArray(jobs) || jobs.length === 0) return { page: [], hasMore: false };
  const survivors: T[] = [];
  const counts = new Map<string, number>();
  for (const job of jobs) {
    const key = companyCapKey(job);
    if (key) {
      const used = counts.get(key) ?? 0;
      if (used >= maxPerCompany) continue;
      counts.set(key, used + 1);
    }
    survivors.push(job);
  }
  return { page: survivors.slice(0, pageSize), hasMore: survivors.length > pageSize };
}

/**
 * The same page, for a walk that must not lose what the cap takes off it (row 271).
 *
 * The walk's anchor becomes the page's last row, so every dropped row above that row has to be retained by the caller.
 * `room` is how many it can still take and `canHold` says which. A row that would leave an unretainable one above it is
 * not taken: the page ends before it, and the next page reads on from there with fresh counts. The first row is always
 * taken, so a page over a non-empty list always advances. `rest` is true when rows below the page are left in `jobs`.
 */
export function capPageHolding<T extends Parameters<typeof companyCapKey>[0]>(
  jobs: T[], maxPerCompany: number, pageSize: number, room: number, canHold: (job: T) => boolean
): { page: T[]; held: T[]; rest: boolean; stopped: boolean } {
  const page: T[] = [];
  const held: T[] = [];
  let dropped: T[] = [];
  let reached = 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < jobs.length && page.length < pageSize; i++) {
    const key = companyCapKey(jobs[i]);
    const used = counts.get(key) ?? 0;
    if (key && used >= maxPerCompany) { dropped.push(jobs[i]); continue; }
    if (dropped.length > 0 && (held.length + dropped.length > room || !dropped.every(canHold))) return { page, held, rest: true, stopped: true };
    held.push(...dropped);
    dropped = [];
    counts.set(key, used + 1);
    page.push(jobs[i]);
    reached = i + 1;
  }
  return { page, held, rest: reached < jobs.length, stopped: false };
}

/** Server-only env var holding the HMAC key for companyGroupId. Never use a NEXT_PUBLIC_ name. */
export const COMPANY_GROUP_SECRET_ENV = "COMPANY_GROUP_ID_SECRET";

export class CompanyGroupSecretMissingError extends Error {
  constructor() {
    super(emptyEnv([COMPANY_GROUP_SECRET_ENV], "jobs/capping")?.error ?? `${COMPANY_GROUP_SECRET_ENV} is not configured`);
    this.name = "CompanyGroupSecretMissingError";
  }
}

/**
 * companyGroupId = first 12 hex chars of HMAC-SHA256(company_id, secret).
 * Same company -> same id, different companies -> different ids, and the real id cannot be recovered
 * without the server-only secret. Uses Web Crypto so it works on Cloudflare edge and Node.
 *
 * The imported key is cached per secret (28 Dec 2026). The import used to sit inside this function, so a 25-row page
 * imported the SAME key 25 times before signing six bytes with it, one id at a time in a sequential loop: measured at
 * 671 ms of an 879 ms signed-in Free cache hit where `db`, `map` and `session` were all 0. Keyed by the secret, so two
 * secrets never share a key, and capped, so a rotated secret cannot leave its predecessor's key in the isolate forever.
 */
const importedHmacKeys = new Map<string, CryptoKey>();
const MAX_IMPORTED_HMAC_KEYS = 4;

async function importCompanyGroupKey(secret: string): Promise<CryptoKey> {
  const cached = importedHmacKeys.get(secret);
  if (cached) return cached;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  if (importedHmacKeys.size >= MAX_IMPORTED_HMAC_KEYS) {
    const oldest = importedHmacKeys.keys().next().value;
    if (oldest !== undefined) importedHmacKeys.delete(oldest);
  }
  importedHmacKeys.set(secret, key);
  return key;
}

async function signCompanyGroupId(key: CryptoKey, companyId: string): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(companyId)));
  let hex = "";
  for (let i = 0; i < 6; i++) hex += sig[i].toString(16).padStart(2, "0");
  return hex;
}

export async function computeCompanyGroupId(companyId: string, secret: string): Promise<string> {
  return signCompanyGroupId(await importCompanyGroupKey(secret), companyId);
}

/**
 * Builds company_id -> companyGroupId for every distinct id. Fails closed: throws
 * CompanyGroupSecretMissingError when there is at least one company id to convert and the secret is
 * absent, so a guest response never falls back to the raw id. With no company ids (empty list, or only
 * null ids) nothing can leak and the secret is not required.
 */
export async function buildCompanyGroupIdMap(
  companyIds: Array<string | null | undefined>,
  secret: string | null | undefined
): Promise<Map<string, string>> {
  const ids = companyIds.filter((id): id is string => Boolean(id));
  const map = new Map<string, string>();
  if (ids.length === 0) return map;
  if (!secret || !secret.trim()) throw new CompanyGroupSecretMissingError();
  // One import for the page, and the signs run together: the page is a set of independent HMACs, and awaiting them one
  // at a time made a 25-row page 25 round trips through an async boundary for no ordering benefit.
  const key = await importCompanyGroupKey(secret);
  const unique = Array.from(new Set(ids));
  const signed = await Promise.all(unique.map(async (id) => [id, await signCompanyGroupId(key, id)] as const));
  for (const [id, groupId] of signed) map.set(id, groupId);
  return map;
}
