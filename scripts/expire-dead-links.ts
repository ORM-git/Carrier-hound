/**
 * Row 173: expire job rows whose destination page is confirmed gone, and keep the ones a site only blocked us on.
 *
 *   npx tsx scripts/expire-dead-links.ts --db [--limit 100] [--sources htmllist,careerspage,...]   (DRY RUN)
 *   npx tsx scripts/expire-dead-links.ts --fixture <file.json>                                     (offline)
 *   npx tsx scripts/expire-dead-links.ts --db --apply [--allow-over-5pct]                          (WRITES)
 *
 * Rows are read in the order they were last checked, never-checked first, and oldest last_seen_at first among those
 * (row 173, 1 Jan 2027). last_seen_at alone re-read the same rows every day: a page that answers, or a site that refuses
 * us, keeps its place at the front because nothing recorded that it had been looked at.
 *
 * A row it expires carries the reason 'dead-link', which the ingest leaves closed even while the employer's list page
 * still links it. A small recheck arm asks for those pages again and clears the reason when one answers; the next ingest
 * that sees the job then reopens it. This pass never makes a row active itself.
 *
 * A dry run is the default and the only mode that has been run against anything. It prints, for the rows it
 * read: how many it would expire, how many it would keep because the site blocked us, how many it could not
 * classify, and a sample of ten to-expire rows with their last_seen_at and posted_at - because the question
 * that matters is whether a row is genuinely dead or merely old, and those two columns answer it.
 *
 * --apply is not to be used until main has seen the dry-run counts and said go. It expires only the 'missing'
 * class, and it refuses to expire more than 5% of the rows it read in one pass without --allow-over-5pct, so a
 * bad DNS day cannot empty a source.
 *
 * The decision itself lives in scripts/lib/deadLinkPolicy.ts; the transport classification is the existing
 * scripts/lib/apply-link-checker.ts, unchanged.
 */
import * as fs from "fs";
import { checkJobs, type ApplyJob, type CheckResult, type CheckerDeps, type FetchFn } from "./lib/apply-link-checker";
import { CONTROL_SHARE, STALE_SHARE_CAP, planExpiries, passVerdict, type ExpiryPlan } from "./lib/deadLinkPolicy";
import { BOARD_SEEN_WINDOW_DAYS } from "../src/lib/ingestion/boardSeenWindow";
import { DEAD_LINK_BUCKET } from "../src/lib/jobs/expiryReason";
import { probeJobsColumn } from "./utils/canonicalJobWrite";

/** The direct-page families the row names as carrying the same rot. */
export const DEFAULT_SOURCES = ["htmllist", "careerspage", "jsonld", "jsonapi", "embeddedjson", "wpjobs"];
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
/** A pass that would expire more than this share of what it read stops, unless it is told not to. */
const SAMPLE_SIZE = 10;
/**
 * The control sample (28 Dec 2026): how many recently-seen rows are probed per run, and the pool they are drawn from.
 *
 * Recently-seen rows are rows a board listed inside the board-seen window, so their dead rate measures the checker,
 * not the corpus. Fifty out of the newest five hundred is enough to catch a checker that has started inventing 404s
 * (two dead in fifty is 4%, three is 6%) without adding a minute to the pass: at the checker's own pace that is
 * fifty requests, a fifth of what the stale arm already issues.
 */
const CONTROL_SIZE = 50;
const CONTROL_POOL = 500;
/**
 * The recheck arm: how many closed dead-link rows are asked for again per pass, and how recently the employer's own page
 * must have listed one. A row nobody lists any more has nothing to reopen it, so its link is not worth a request.
 */
const RECHECK_SIZE = 50;
const RECHECK_LISTED_DAYS = 7;

class NotRun extends Error {}
function notRun(reason: string): never {
  throw new NotRun(reason);
}

export interface UniverseRow extends ApplyJob {
  source: string;
  last_seen_at: string | null;
  posted_at: string | null;
  first_seen_at: string | null;
}

function parseArgs(argv: string[]) {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const limitRaw = get("--limit");
  const limit = limitRaw === undefined ? DEFAULT_LIMIT : Number(limitRaw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) notRun(`--limit must be 1..${MAX_LIMIT}, got ${limitRaw}`);
  const sources = (get("--sources") ?? DEFAULT_SOURCES.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const concRaw = get("--concurrency");
  const concurrency = concRaw === undefined ? 5 : Number(concRaw);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 20) notRun(`--concurrency must be 1..20, got ${concRaw}`);
  return {
    fixture: get("--fixture"),
    db: argv.includes("--db"),
    apply: argv.includes("--apply"),
    allowOver: argv.includes("--allow-over-5pct"),
    limit,
    sources,
    concurrency,
  };
}

/** The board-seen flag, read exactly as scripts/ingest.ts reads it (name and rule are the contract). */
const BOARD_SEEN_FLAG = "INGEST_BOARD_SEEN";
function boardSeenOn(): boolean {
  return (process.env[BOARD_SEEN_FLAG] ?? "").trim().toLowerCase() === "true";
}

const DB_COLUMNS = "id, title, company, apply_url, source, source_id, last_seen_at, posted_at, first_seen_at";
const SCAN_PAGE = 500;
/** How far one pass may look for rows the sweep should actually check. A cap, not a target: a pass that hits it says so. */
const MAX_SCAN = 20_000;

/**
 * Boards read completely inside the window, keyed by source_id (24 Dec 2026).
 *
 * With the board-seen flag on, `last_seen_at` stops moving for a board the crawl read completely, so ordering the
 * universe by it puts every such board at the head of the queue permanently and the sweep re-checks the same rows
 * every pass - the "22 rows a day" spin the ordering comment below records fixing once, rebuilt from the other side.
 * A board read recently is the LEAST likely to have dropped a posting, so it goes to the back of the queue: that is
 * what this set is for.
 */
async function loadFreshBoards(client: any, nowIso: string): Promise<Set<string>> {
  const fresh = new Set<string>();
  const cutoff = new Date(Date.parse(nowIso) - BOARD_SEEN_WINDOW_DAYS * 86400e3).toISOString();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client
      .from("job_board_seen")
      .select("source_id, seen_at")
      .gte("seen_at", cutoff)
      .order("source_id", { ascending: true })
      .range(from, from + 999);
    if (error) return fresh; // No board liveness: the old ordering, which is always safe.
    const page = (data ?? []) as Array<{ source_id?: string }>;
    for (const row of page) if (row.source_id) fresh.add(row.source_id);
    if (page.length < 1000) break;
  }
  return fresh;
}

/**
 * One page of the stale arm. With link_checked_at the queue moves: a row that was read goes to the back whatever its page
 * answered. Without the column (migration 20270101c not applied) the order is the one it always was.
 */
export function stalePage(client: any, sources: string[], from: number, hasLinkChecked: boolean) {
  let query = client
    .from("jobs")
    .select(DB_COLUMNS)
    .eq("is_active", true)
    .in("source", sources)
    .not("apply_url", "is", null);
  if (hasLinkChecked) query = query.order("link_checked_at", { ascending: true, nullsFirst: true });
  return query
    .order("last_seen_at", { ascending: true, nullsFirst: true })
    .order("id", { ascending: true })
    .range(from, from + SCAN_PAGE - 1);
}

async function loadDb(sources: string[], limit: number): Promise<{ rows: UniverseRow[]; client: any; hasLinkChecked: boolean }> {
  const dotenv = await import("dotenv");
  dotenv.config({ path: ".env.local" });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) notRun("Supabase URL or service key not configured (.env.local); this pass needs the service role to read and write jobs.");
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(url, key);
  const hasLinkChecked = await probeJobsColumn(client, "link_checked_at");
  if (!hasLinkChecked) {
    console.log("Link checks:      jobs.link_checked_at is missing (migration 20270101c), so this pass cannot record what it read.");
  }
  // Inside one link_checked_at, oldest last_seen_at first, nulls first: the rows a board stopped listing are the ones
  // whose last_seen_at is oldest, and a row that was never stamped at all is the stalest of the lot. Newest-first re-read the same recent rows every
  // pass and advanced only by the handful it expired - 22 rows a day out of a corpus that needs a sweep, which is
  // spinning rather than cleaning.
  //
  // 24 Dec: with board-seen on, the stamp is frozen for every board read completely, so "oldest stamp" stops meaning
  // "least recently read". The fresh-board set is applied as an exclusion, and the pass walks forward until it has
  // `limit` rows that are worth checking - reporting how far it looked, because a sweep that has to walk the whole
  // corpus to find one eligible row is a number the reader needs to see, not a detail.
  const fresh = boardSeenOn() ? await loadFreshBoards(client, new Date().toISOString()) : new Set<string>();
  const rows: UniverseRow[] = [];
  let scanned = 0;
  let skippedFrozen = 0;
  for (let from = 0; rows.length < limit && scanned < MAX_SCAN; from += SCAN_PAGE) {
    const { data, error } = await stalePage(client, sources, from, hasLinkChecked);
    if (error) notRun(`database query failed: ${error.message}`);
    const batch = (data ?? []) as Array<UniverseRow & { source_id?: string | null }>;
    if (batch.length === 0) break;
    scanned += batch.length;
    for (const row of batch) {
      if (row.source_id && fresh.has(row.source_id)) {
        skippedFrozen++;
        continue;
      }
      if (rows.length < limit) rows.push(row);
    }
    if (batch.length < SCAN_PAGE) break;
  }
  if (fresh.size > 0) {
    console.log(
      `Board liveness:   ${fresh.size} board(s) read inside ${BOARD_SEEN_WINDOW_DAYS} days; ${skippedFrozen} row(s) skipped as recently-read, ${scanned} row(s) scanned to find ${rows.length}.`
    );
    if (rows.length < limit && scanned >= MAX_SCAN) {
      console.log(
        `                  the scan cap (${MAX_SCAN}) was reached before the limit: this pass checked ${rows.length} of ${limit}.`
      );
    }
  }
  return { rows, client, hasLinkChecked };
}

/** Closed dead-link rows that the employer's page still lists, longest-unchecked first. */
export async function loadRecheckRows(client: any, sources: string[], nowIso: string, size = RECHECK_SIZE): Promise<UniverseRow[]> {
  const listedSince = new Date(Date.parse(nowIso) - RECHECK_LISTED_DAYS * 86400e3).toISOString();
  const { data, error } = await client
    .from("jobs")
    .select(DB_COLUMNS)
    .eq("is_active", false)
    .eq("expiry_reason", DEAD_LINK_BUCKET)
    .in("source", sources)
    .not("apply_url", "is", null)
    .gte("last_seen_at", listedSince)
    .order("link_checked_at", { ascending: true, nullsFirst: true })
    .order("id", { ascending: true })
    .limit(size);
  if (error) notRun(`recheck query failed: ${error.message}`);
  return (data ?? []) as UniverseRow[];
}

/** A small deterministic shuffle: the same day picks the same rows, so a rerun reproduces a report. */
function seededShuffle<T>(items: T[], seed: string): T[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * The control sample: recently-seen active rows, drawn from the newest pool.
 *
 * Read separately from the stale arm on purpose. The stale arm asks "what should be expired"; this asks "is the
 * instrument still telling the truth", and the only population that can answer that is one where a high dead rate
 * would be surprising.
 */
async function loadControlSample(client: any, sources: string[], size: number, nowIso: string): Promise<UniverseRow[]> {
  const { data, error } = await client
    .from("jobs")
    .select(DB_COLUMNS)
    .eq("is_active", true)
    .in("source", sources)
    .not("apply_url", "is", null)
    .not("last_seen_at", "is", null)
    .order("last_seen_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(CONTROL_POOL);
  if (error) notRun(`control sample query failed: ${error.message}`);
  const pool = (data ?? []) as UniverseRow[];
  if (pool.length === 0) return [];
  return seededShuffle(pool, nowIso.slice(0, 10)).slice(0, size);
}

function loadFixture(path: string): UniverseRow[] {
  let fx: { jobs?: UniverseRow[]; control?: UniverseRow[] };
  try {
    fx = JSON.parse(fs.readFileSync(path, "utf8"));
  } catch (e) {
    notRun(`cannot read fixture ${path}: ${(e as Error).message}`);
  }
  if (!Array.isArray(fx.jobs)) notRun(`fixture ${path} has no "jobs" array`);
  return fx.jobs.map((j) => ({
    source: j.source ?? "htmllist",
    last_seen_at: j.last_seen_at ?? null,
    posted_at: j.posted_at ?? null,
    first_seen_at: j.first_seen_at ?? null,
    id: j.id,
    title: j.title,
    company: j.company,
    apply_url: j.apply_url,
  }));
}

/** The fixture's control sample, if it carries one. Absent means the guard has nothing to check the checker against. */
function loadControlFixture(path: string): UniverseRow[] {
  const fx = JSON.parse(fs.readFileSync(path, "utf8")) as { control?: UniverseRow[] };
  return (fx.control ?? []).map((j) => ({
    source: j.source ?? "htmllist",
    last_seen_at: j.last_seen_at ?? null,
    posted_at: j.posted_at ?? null,
    first_seen_at: j.first_seen_at ?? null,
    id: j.id,
    title: j.title,
    company: j.company,
    apply_url: j.apply_url,
  }));
}

/** Fixture mode answers each URL from the fixture, so the whole pass runs with no network. */
function fixtureDeps(path: string): Pick<CheckerDeps, "fetch" | "lookup"> {
  const fx = JSON.parse(fs.readFileSync(path, "utf8")) as {
    dns?: Record<string, string>;
    responses?: Record<string, { status: number; headers?: Record<string, string> }>;
  };
  const dns = fx.dns ?? {};
  const responses = fx.responses ?? {};
  const fetch: FetchFn = async (url, init) => {
    const r = responses[`${init.method} ${url}`] ?? responses[url];
    if (!r) throw new TypeError(`fixture has no response for ${init.method} ${url}`);
    return new Response(null, { status: r.status, headers: r.headers });
  };
  const lookup = async (host: string) => {
    if (!dns[host]) throw new Error(`fixture DNS: ENOTFOUND ${host}`);
    return [{ address: dns[host], family: dns[host].includes(":") ? 6 : 4 }];
  };
  return { fetch, lookup };
}

function printPlan(plan: ExpiryPlan, read: number, apply: boolean) {
  console.log(`Rows read:        ${read}`);
  console.log(`Would expire:     ${plan.expire.length}  (404/410: the page is confirmed gone)`);
  console.log(`Kept, blocked:    ${plan.blocked.length}  (401/403/429 or a challenge: the site is refusing us)`);
  console.log(`Kept, other:      ${plan.keep.length}`);
  console.log(`Unclassified:     ${plan.unclassified.length}`);
  console.log(apply ? "\nAPPLY MODE: the rows below are being expired." : "\nDRY RUN: nothing is written. Pass --apply only when main has seen these numbers.");
  if (plan.expire.length > 0) {
    console.log(`\nSample of the rows it would expire (up to ${SAMPLE_SIZE}), oldest last_seen_at first:`);
    for (const row of plan.expire.slice(0, SAMPLE_SIZE)) {
      console.log(`  ${row.category.padEnd(12)} ${row.company} - ${row.title}`);
      console.log(`      ${row.apply_url}`);
    }
  }
  if (plan.blocked.length > 0) {
    console.log("\nSample of the rows it would keep as blocked:");
    for (const row of plan.blocked.slice(0, SAMPLE_SIZE)) console.log(`  ${row.company} - ${row.title} :: ${row.apply_url}`);
  }
}

/**
 * Postgres' code for a refused CHECK. jobs_expiry_reason_check must be widened to allow 'dead-link' BEFORE anything writes
 * it, and the SQL lane does that, not a migration here. Should the column arrive first, the reason is refused and the row
 * is closed without one, as it always was: the wrong order costs the label, never the expiry.
 */
const CHECK_REFUSED = "23514";

/**
 * Write the expiry for the planned rows. Only ever called with plan.expire, and only under --apply.
 * Chunked so one statement cannot carry the whole set, and idempotent: a row already inactive matches nothing.
 */
export async function applyExpiries(
  client: { from: (t: string) => any },
  ids: string[],
  now: string = new Date().toISOString(),
  chunkSize = 50,
  /** True only where jobs.link_checked_at exists (migration 20270101c). See CHECK_REFUSED for the constraint. */
  stampReason = false
): Promise<{ expired: number; failed: number; unlabelled: number }> {
  let expired = 0;
  let failed = 0;
  let unlabelled = 0;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const close = (label: Record<string, unknown>) =>
      client
        .from("jobs")
        .update({ is_active: false, status: "expired", expires_at: now, ...label })
        .in("id", chunk)
        .eq("is_active", true);
    let { error } = await close(stampReason ? { expired_at: now, expiry_reason: DEAD_LINK_BUCKET, link_checked_at: now } : {});
    if (stampReason && error?.code === CHECK_REFUSED) {
      ({ error } = await close({ link_checked_at: now }));
      if (!error) unlabelled += chunk.length;
    }
    if (error) failed += chunk.length;
    else expired += chunk.length;
  }
  return { expired, failed, unlabelled };
}

/** Record that these rows' pages were asked for, whatever they answered, so the next pass reads different rows. */
export async function stampChecked(
  client: { from: (t: string) => any },
  ids: string[],
  now: string = new Date().toISOString(),
  chunkSize = 50
): Promise<{ stamped: number; failed: number }> {
  let stamped = 0;
  let failed = 0;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const { error } = await client.from("jobs").update({ link_checked_at: now }).in("id", chunk);
    if (error) failed += chunk.length;
    else stamped += chunk.length;
  }
  return { stamped, failed };
}

/**
 * Clear the dead-link reason on rows whose page answers again. The row stays closed: the next ingest that sees the job
 * listed reopens it, so "is this job live" keeps one owner.
 */
export async function clearDeadLinks(
  client: { from: (t: string) => any },
  ids: string[],
  now: string = new Date().toISOString(),
  chunkSize = 50
): Promise<{ cleared: number; failed: number }> {
  let cleared = 0;
  let failed = 0;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const { error } = await client
      .from("jobs")
      .update({ expired_at: null, expiry_reason: null, link_checked_at: now })
      .in("id", chunk)
      .eq("is_active", false)
      .eq("expiry_reason", DEAD_LINK_BUCKET);
    if (error) failed += chunk.length;
    else cleared += chunk.length;
  }
  return { cleared, failed };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.fixture && args.db) notRun("choose one of --fixture or --db, not both.");
  if (!args.fixture && !args.db) notRun("no input mode. Pass --fixture <file.json> (offline) or --db (needs .env.local).");
  const loaded = args.fixture ? { rows: loadFixture(args.fixture), client: null as any, hasLinkChecked: false } : await loadDb(args.sources, args.limit);
  const rows = loaded.rows;
  const dbClient = loaded.client;
  if (rows.length === 0) notRun("selection universe is empty.");

  const base = args.fixture
    ? (fixtureDeps(args.fixture) as Pick<CheckerDeps, "fetch" | "lookup">)
    : { fetch: (await import("undici")).fetch as unknown as FetchFn };
  // Count the requests actually issued, beside the classifications. A pass that classifies 2,000 rows while issuing
  // 100 requests is not reading what it thinks it is reading, and the counts are the only way to see that from the
  // report alone.
  let requestsIssued = 0;
  const countedFetch: FetchFn = (url, init) => {
    requestsIssued += 1;
    return base.fetch(url, init);
  };
  const deps: CheckerDeps = {
    ...base,
    fetch: countedFetch,
    concurrency: args.concurrency,
    now: () => Date.now(),
    sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  };
  const results: CheckResult[] = await checkJobs(rows, deps);
  const plan = planExpiries(
    results.map((r, i) => ({ ...r, apply_url: rows[i]?.apply_url, last_seen_at: rows[i]?.last_seen_at, posted_at: rows[i]?.posted_at } as any))
  );

  // The control arm (28 Dec 2026), probed with the same checker in the same run: a high dead rate here is a broken
  // checker, not rot, because these are rows a board listed recently.
  const controlRows = args.fixture
    ? loadControlFixture(args.fixture)
    : await loadControlSample(dbClient, args.sources, CONTROL_SIZE, new Date().toISOString());
  const controlResults: CheckResult[] = controlRows.length > 0 ? await checkJobs(controlRows, deps) : [];
  const controlPlan = planExpiries(
    controlResults.map((r, i) => ({ ...r, apply_url: controlRows[i]?.apply_url, last_seen_at: controlRows[i]?.last_seen_at, posted_at: controlRows[i]?.posted_at } as any))
  );

  // The recheck arm: closed rows whose reason is ours, asked for again. Counted apart from both other arms, because a
  // dead answer here is expected and says nothing about the checker.
  const recheckRows = dbClient && loaded.hasLinkChecked
    ? await loadRecheckRows(dbClient, args.sources, new Date().toISOString())
    : [];
  const recheckResults: CheckResult[] = recheckRows.length > 0 ? await checkJobs(recheckRows, deps) : [];
  const answeringAgain = recheckResults.filter((r) => r.category === "reachable").map((r) => r.id);

  // The verdict is reached before anything is printed as applied and before anything is written: a run that stops
  // must never have written first and reported after.
  const verdict = passVerdict({
    controlExpire: controlPlan.expire.length,
    controlRead: controlRows.length,
    staleExpire: plan.expire.length,
    staleRead: rows.length,
  });

  printPlan(plan, rows.length, args.apply);
  console.log(`Requests issued:  ${requestsIssued}  (one per row checked, plus any retry the checker made)`);

  // The sample the report needs: the two columns that tell a dead link from an old one.
  if (plan.expire.length > 0) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    console.log("\nThe same ten rows with their dates (an old last_seen_at means the board has not listed it in a while):");
    for (const row of plan.expire.slice(0, SAMPLE_SIZE)) {
      const r = byId.get(row.id);
      console.log(`  ${row.id}  last_seen_at=${r?.last_seen_at ?? "-"}  posted_at=${r?.posted_at ?? "-"}  first_seen_at=${r?.first_seen_at ?? "-"}  ${row.company}`);
    }
  }

  // The two-arm guard, printed in both modes so a dry run says what an apply would do.
  console.log(
    `Control sample:   ${controlRows.length} recently-seen row(s) probed, ${controlPlan.expire.length} confirmed gone ` +
      `(${controlRows.length > 0 ? ((controlPlan.expire.length / controlRows.length) * 100).toFixed(1) : "0.0"}%; the share is ${(CONTROL_SHARE * 100).toFixed(0)}%)`
  );
  if (loaded.hasLinkChecked) {
    console.log(`Recheck:          ${recheckRows.length} closed dead-link row(s) still listed, ${answeringAgain.length} answering again`);
  }
  console.log(`Safety:           ${verdict.allowed ? "ALLOWED" : "STOPPED"} - ${verdict.reason}`);
  if (args.allowOver) {
    console.log("                  note: --allow-over-5pct no longer lifts anything; the control share and the stale ceiling are what a run reports, not what it overrides.");
  }

  if (!args.apply) {
    console.log("\nNo writes. Exit 0.");
    return;
  }

  if (!verdict.allowed) {
    notRun(`refusing to write: ${verdict.reason}`);
  }
  const dotenv = await import("dotenv");
  dotenv.config({ path: ".env.local" });
  const { createClient } = await import("@supabase/supabase-js");
  const client =
    dbClient ?? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const { expired, failed, unlabelled } = await applyExpiries(client, plan.expire.map((r) => r.id), undefined, undefined, loaded.hasLinkChecked);
  console.log(`\nExpired ${expired} row(s); ${failed} failed.`);
  if (unlabelled > 0) {
    console.warn(`${unlabelled} of them carry no reason: jobs_expiry_reason_check does not allow '${DEAD_LINK_BUCKET}' yet. Widen it, or the next ingest can reopen them.`);
  }
  let recordFailed = 0;
  if (loaded.hasLinkChecked) {
    // Only after an allowed verdict: a run stopped for a broken checker has not learned anything about these rows.
    // Expired rows took their stamp in the expiry itself, so a row whose expiry failed is read again next time.
    const expiring = new Set(plan.expire.map((r) => r.id));
    const clearing = new Set(answeringAgain);
    const cleared = await clearDeadLinks(client, answeringAgain);
    const stamped = await stampChecked(client, [
      ...rows.map((r) => r.id).filter((id) => !expiring.has(id)),
      ...recheckRows.map((r) => r.id).filter((id) => !clearing.has(id)),
    ]);
    recordFailed = cleared.failed + stamped.failed;
    console.log(`Recorded as checked: ${stamped.stamped} row(s). Dead-link reason cleared: ${cleared.cleared}. ${recordFailed} failed.`);
  }
  if (failed > 0 || recordFailed > 0) process.exitCode = 1;
}

const isCli = process.argv[1] && /expire-dead-links\.(ts|js)$/.test(process.argv[1]);
if (isCli) {
  main().catch((e) => {
    if (e instanceof NotRun) {
      console.error(`NOT RUN: ${e.message}`);
      process.exit(3);
    }
    console.error(e);
    process.exit(1);
  });
}
