/**
 * Re-verify the discovered candidate file before a wiring wave (26 Dec 2026).
 *
 * WHY. `data/ats-candidates.json` is a snapshot: a board is probed once, its `job_count` is written down, and nothing
 * ever asks again. Measured on 26 Dec 2026, probing all 44 unwired boards in that file against their own endpoints:
 * **18 answered 200 with postings, 13 answered 200 with an empty list, 13 answered 404.** The file had been verified
 * on 28 Oct, and two months was long enough for a third of it to die and another third to go quiet. A verified file
 * with no re-verification is a snapshot pretending to be a queue, and the quiet third is worse than the dead third
 * because a 404 at least announces itself.
 *
 * WHAT THIS DOES. Probes every candidate that is not already wired, sorts each into one verdict, and by default
 * reports. `--write-config` appends the live ones to scripts/config/companies-scheduled.json (config lines only, the
 * same shape every other board uses). `--write-data` rewrites the candidate file: live and empty boards keep their
 * entry with the new count and date, dead boards are dropped. Re-runnable by design - it is meant to run before every
 * wave, and a second run with nothing changed wires nothing.
 *
 * WHAT IT REFUSES TO DO. It never calls a board dead on a 403, 406 or 429. A block is the host refusing us, not a
 * board that has closed, and retiring a working board because a CDN had a bad afternoon is the failure this pipeline
 * has spent the week removing. Blocked and errored boards are reported and left exactly as they are.
 *
 * Usage: npx tsx scripts/reverify-ats-candidates.ts [--write-config] [--write-data] [--limit N] [--json]
 */
import fs from "fs";
import path from "path";

export type Verdict = "live" | "empty" | "dead" | "blocked" | "error" | "unsupported";

export interface Candidate {
  ats: string;
  token: string;
  company?: string | null;
  job_count?: number | null;
  verified_at?: string | null;
  [k: string]: unknown;
}

export interface ProbeResult {
  ats: string;
  token: string;
  verdict: Verdict;
  postings: number | null;
  httpStatus: number | null;
  note?: string;
}

/**
 * The probe URL for a candidate, or null when this script has no shape for its provider.
 *
 * These are the same endpoints the adapters in scripts/adapters/ call, copied rather than imported: importing an
 * adapter would run its normalisation, and the question here is only "does the board answer with postings".
 */
export function probeUrl(ats: string, token: string): string | null {
  const a = ats.toLowerCase();
  const t = encodeURIComponent(token);
  switch (a) {
    case "greenhouse":
      return `https://boards-api.greenhouse.io/v1/boards/${t}/jobs?content=true&pay_transparency=true`;
    case "ashby":
      return `https://api.ashbyhq.com/posting-api/job-board/${t}?includeCompensation=true`;
    case "lever":
      return `https://api.lever.co/v0/postings/${t}?mode=json&limit=1`;
    case "workable":
      return `https://apply.workable.com/api/v1/widget/accounts/${t}?details=true`;
    case "smartrecruiters":
      return `https://api.smartrecruiters.com/v1/companies/${t}/postings?limit=1`;
    case "bamboohr":
      return `https://${t}.bamboohr.com/careers/list`;
    case "recruitee":
      return `https://${t}.recruitee.com/api/offers/`;
    default:
      return null;
  }
}

/** How many postings a provider's own list shape reports. -1 when the shape is not understood. */
export function postingsIn(ats: string, body: unknown): number {
  if (!body) return -1;
  if (Array.isArray(body)) return body.length;
  const b = body as Record<string, any>;
  for (const key of ["jobs", "offers", "content", "result", "postings"]) {
    if (Array.isArray(b[key])) return b[key].length;
  }
  return -1;
}

/**
 * The verdict for one answer.
 *
 * `postings === null` means the body was not a list we understand: that is an error, never "empty", because calling
 * an unreadable answer empty is how a working board gets retired.
 */
export function verdictFor(httpStatus: number | null, postings: number | null): Verdict {
  if (httpStatus === 200) {
    if (postings === null || postings < 0) return "error";
    return postings > 0 ? "live" : "empty";
  }
  if (httpStatus === 404 || httpStatus === 410) return "dead";
  if (httpStatus === 403 || httpStatus === 406 || httpStatus === 429) return "blocked";
  return "error";
}

export interface WavePlan {
  toWire: ProbeResult[];
  empty: ProbeResult[];
  dead: ProbeResult[];
  blocked: ProbeResult[];
  errored: ProbeResult[];
  unsupported: ProbeResult[];
}

/**
 * What a wave would do, given the probes and what is already wired.
 *
 * Only `live` is wired. Everything else is reported, and nothing is retired here: `--write-data` drops dead boards
 * from the candidate file, which is a list of candidates, not a list of enabled boards.
 */
/**
 * The keys a wired board can be recognised by.
 *
 * Two shapes, because the config does not use one: most ids are `<type>-<target>`, but not all (`api-arbeitnow` is
 * type `arbeitnow` with a URL target), so matching on the id alone re-probes boards that are already wired - and a
 * wave that re-probes a wired board is a wave that can wire it twice.
 */
export function wiredKeys(config: Array<Record<string, any>>): Set<string> {
  const keys = new Set<string>();
  for (const c of config) {
    if (c?.id) keys.add(String(c.id).toLowerCase());
    if (c?.type && c?.target) keys.add(`${String(c.type).toLowerCase()}:${String(c.target).toLowerCase()}`);
  }
  return keys;
}

export function isWired(ats: string, token: string, wired: ReadonlySet<string>): boolean {
  const a = ats.toLowerCase();
  const t = token.toLowerCase();
  return wired.has(`${a}-${t}`) || wired.has(`${a}:${t}`);
}

export function planWave(results: ProbeResult[], wiredIds: ReadonlySet<string>): WavePlan {
  const plan: WavePlan = { toWire: [], empty: [], dead: [], blocked: [], errored: [], unsupported: [] };
  for (const r of results) {
    switch (r.verdict) {
      case "live":
        if (!isWired(r.ats, r.token, wiredIds)) plan.toWire.push(r);
        break;
      case "empty":
        plan.empty.push(r);
        break;
      case "dead":
        plan.dead.push(r);
        break;
      case "blocked":
        plan.blocked.push(r);
        break;
      case "unsupported":
        plan.unsupported.push(r);
        break;
      default:
        plan.errored.push(r);
    }
  }
  return plan;
}

export function configEntry(r: ProbeResult, company?: string | null): Record<string, unknown> {
  const token = r.token.toLowerCase();
  const name = company && company.trim() ? company.trim() : token.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return { id: `${r.ats.toLowerCase()}-${token}`, name, type: r.ats.toLowerCase(), target: token, enabled: true };
}

/** The candidate file after a wave: live and empty keep their entry with the new count; dead and blocked stay put. */
export function nextCandidateFile(candidates: Candidate[], results: ProbeResult[], nowIso: string): Candidate[] {
  const byId = new Map<string, ProbeResult>();
  for (const r of results) byId.set(`${r.ats.toLowerCase()}-${r.token.toLowerCase()}`, r);
  const out: Candidate[] = [];
  for (const c of candidates) {
    const key = `${String(c.ats).toLowerCase()}-${String(c.token).toLowerCase()}`;
    const r = byId.get(key);
    if (!r) { out.push(c); continue; }
    if (r.verdict === "dead") continue;                     // gone: drop it
    if (r.verdict === "live" || r.verdict === "empty") {
      out.push({ ...c, job_count: r.postings ?? c.job_count ?? null, verified_at: nowIso, last_verdict: r.verdict });
      continue;
    }
    out.push({ ...c, last_verdict: r.verdict, last_probe_at: nowIso }); // blocked/error: unchanged standing
  }
  return out;
}

const HOST_THROTTLE_MS = 1000;
const TIMEOUT_MS = 20000;

async function fetchPostings(url: string): Promise<{ status: number | null; body: unknown }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "CareerMonkeBot/1.0", Accept: "application/json" },
      signal: ctrl.signal,
    });
    const text = await res.text();
    let body: unknown = null;
    try { body = JSON.parse(text); } catch { body = null; }
    return { status: res.status, body };
  } catch {
    return { status: null, body: null };
  } finally {
    clearTimeout(timer);
  }
}

/** Probe one candidate, including Lever's EU-host fallback (the adapter does the same). */
export async function probeOne(
  c: Candidate,
  deps: { fetchPostings?: (url: string) => Promise<{ status: number | null; body: unknown }>; sleep?: (ms: number) => Promise<void> } = {}
): Promise<ProbeResult> {
  const doFetch = deps.fetchPostings ?? fetchPostings;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const ats = String(c.ats).toLowerCase();
  const token = String(c.token);
  const url = probeUrl(ats, token);
  if (!url) return { ats, token, verdict: "unsupported", postings: null, httpStatus: null, note: "no probe shape for this provider" };

  let { status, body } = await doFetch(url);
  let postings = status === 200 ? postingsIn(ats, body) : null;
  let verdict = verdictFor(status, postings);

  if (ats === "lever" && verdict === "dead") {
    await sleep(HOST_THROTTLE_MS);
    const eu = `https://api.eu.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json&limit=1`;
    const second = await doFetch(eu);
    if (second.status === 200) {
      status = second.status;
      postings = postingsIn(ats, second.body);
      verdict = verdictFor(status, postings);
      return { ats, token, verdict, postings, httpStatus: status, note: "eu host" };
    }
  }
  return { ats, token, verdict, postings: postings === null ? null : postings, httpStatus: status };
}

async function main() {
  const args = process.argv.slice(2);
  const writeConfig = args.includes("--write-config");
  const writeData = args.includes("--write-data");
  const asJson = args.includes("--json");
  const limitArg = args.indexOf("--limit");
  const limit = limitArg >= 0 ? Number(args[limitArg + 1]) : Infinity;

  const root = process.cwd();
  const candidatesPath = path.join(root, "data/ats-candidates.json");
  const configPath = path.join(root, "scripts/config/companies-scheduled.json");
  const candidates: Candidate[] = JSON.parse(fs.readFileSync(candidatesPath, "utf8"));
  const config: Array<Record<string, any>> = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const wired = wiredKeys(config);

  const todo = candidates
    .filter((c) => !isWired(String(c.ats), String(c.token), wired))
    .slice(0, Number.isFinite(limit) ? limit : undefined);

  const results: ProbeResult[] = [];
  const lastHitByHost = new Map<string, number>();
  for (const c of todo) {
    const host = (probeUrl(String(c.ats), String(c.token)) || "").split("/")[2] || "none";
    const last = lastHitByHost.get(host) ?? 0;
    const wait = last + HOST_THROTTLE_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const r = await probeOne(c);
    lastHitByHost.set(host, Date.now());
    results.push(r);
    if (!asJson) console.log(`${r.verdict.padEnd(12)} ${r.ats}:${r.token}  http=${r.httpStatus ?? "-"}  postings=${r.postings ?? "-"}${r.note ? "  (" + r.note + ")" : ""}`);
  }

  const plan = planWave(results, wired);
  const nowIso = new Date().toISOString();

  if (writeConfig && plan.toWire.length > 0) {
    const additions = plan.toWire.map((r) => configEntry(r, candidates.find((c) => String(c.token).toLowerCase() === r.token.toLowerCase())?.company));
    const merged = [...config, ...additions];
    fs.writeFileSync(configPath, JSON.stringify(merged, null, 2) + "\n");
  }
  if (writeData) {
    fs.writeFileSync(candidatesPath, JSON.stringify(nextCandidateFile(candidates, results, nowIso), null, 2) + "\n");
  }

  const summary = {
    probed: results.length,
    live: plan.toWire.length,
    empty: plan.empty.length,
    dead: plan.dead.length,
    blocked: plan.blocked.length,
    errored: plan.errored.length,
    unsupported: plan.unsupported.length,
    wiredNow: writeConfig ? plan.toWire.length : 0,
    results,
  };
  if (asJson) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(
      `\nProbed ${summary.probed}: live ${summary.live}, empty ${summary.empty}, dead ${summary.dead}, ` +
        `blocked ${summary.blocked}, error ${summary.errored}, unsupported ${summary.unsupported}.` +
        (writeConfig ? ` Wired ${summary.wiredNow}.` : " Nothing written (pass --write-config / --write-data).")
    );
  }
}

// Exact basename, not endsWith: a test file named test-reverify-ats-candidates.ts ends with this file's name, and
// endsWith would run the probe loop on import. That is the same shape as the guard in scripts/ingest.ts, which is
// why this one is written the safe way.
const invokedDirectly = Boolean(process.argv[1]) && path.basename(process.argv[1]) === "reverify-ats-candidates.ts";
if (invokedDirectly) {
  main().catch((e) => {
    console.error("[REVERIFY-FAILED]", e?.message || e);
    process.exit(1);
  });
}
