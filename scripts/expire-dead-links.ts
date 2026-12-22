/**
 * Row 173: expire job rows whose destination page is confirmed gone, and keep the ones a site only blocked us on.
 *
 *   npx tsx scripts/expire-dead-links.ts --db [--limit 100] [--sources htmllist,careerspage,...]   (DRY RUN)
 *   npx tsx scripts/expire-dead-links.ts --fixture <file.json>                                     (offline)
 *   npx tsx scripts/expire-dead-links.ts --db --apply [--allow-over-5pct]                          (WRITES)
 *
 * Rows are read oldest-last_seen_at first, so each pass works on the postings a board has most likely dropped
 * rather than re-checking the same fresh rows: newest-first advanced by only the handful it expired per pass.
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
import { planExpiries, safetyVerdict, type ExpiryPlan } from "./lib/deadLinkPolicy";

/** The direct-page families the row names as carrying the same rot. */
export const DEFAULT_SOURCES = ["htmllist", "careerspage", "jsonld", "jsonapi", "embeddedjson", "wpjobs"];
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
/** A pass that would expire more than this share of what it read stops, unless it is told not to. */
const SAFETY_SHARE = 0.05;
const SAMPLE_SIZE = 10;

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

async function loadDb(sources: string[], limit: number): Promise<UniverseRow[]> {
  const dotenv = await import("dotenv");
  dotenv.config({ path: ".env.local" });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) notRun("Supabase URL or service key not configured (.env.local); this pass needs the service role to read and write jobs.");
  const { createClient } = await import("@supabase/supabase-js");
  const { data, error } = await createClient(url, key)
    .from("jobs")
    .select("id, title, company, apply_url, source, last_seen_at, posted_at, first_seen_at")
    .eq("is_active", true)
    .in("source", sources)
    .not("apply_url", "is", null)
    // Oldest first, nulls first: the rows a board stopped listing are the ones whose last_seen_at is oldest, and a
    // row that was never stamped at all is the stalest of the lot. Newest-first re-read the same recent rows every
    // pass and advanced only by the handful it expired - 22 rows a day out of a corpus that needs a sweep, which is
    // spinning rather than cleaning.
    .order("last_seen_at", { ascending: true, nullsFirst: true })
    .limit(limit);
  if (error) notRun(`database query failed: ${error.message}`);
  return (data ?? []) as UniverseRow[];
}

function loadFixture(path: string): UniverseRow[] {
  let fx: { jobs?: UniverseRow[] };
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
 * Write the expiry for the planned rows. Only ever called with plan.expire, and only under --apply.
 * Chunked so one statement cannot carry the whole set, and idempotent: a row already inactive matches nothing.
 */
export async function applyExpiries(
  client: { from: (t: string) => any },
  ids: string[],
  now: string = new Date().toISOString(),
  chunkSize = 50
): Promise<{ expired: number; failed: number }> {
  let expired = 0;
  let failed = 0;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const { error } = await client
      .from("jobs")
      .update({ is_active: false, status: "expired", expires_at: now })
      .in("id", chunk)
      .eq("is_active", true);
    if (error) failed += chunk.length;
    else expired += chunk.length;
  }
  return { expired, failed };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.fixture && args.db) notRun("choose one of --fixture or --db, not both.");
  if (!args.fixture && !args.db) notRun("no input mode. Pass --fixture <file.json> (offline) or --db (needs .env.local).");
  const rows = args.fixture ? loadFixture(args.fixture) : await loadDb(args.sources, args.limit);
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

  if (!args.apply) {
    console.log("\nNo writes. Exit 0.");
    return;
  }

  const verdict = safetyVerdict(plan.expire.length, rows.length, SAFETY_SHARE);
  if (!verdict.allowed && !args.allowOver) {
    notRun(`refusing to write: ${verdict.reason}. Re-run with --allow-over-5pct if that is really the corpus.`);
  }
  const dotenv = await import("dotenv");
  dotenv.config({ path: ".env.local" });
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const { expired, failed } = await applyExpiries(client, plan.expire.map((r) => r.id));
  console.log(`\nExpired ${expired} row(s); ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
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
