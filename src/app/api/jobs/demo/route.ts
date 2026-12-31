import { NextResponse } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { checkRateLimit, getClientIpFromRequest, getRuntimeEnv, getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimit, searchRateLimitStore } from "@/lib/api/sharedRateLimit";
import { verifyDemoSession, DEMO_GUEST_OPEN_IDS } from "@/lib/demo/demoSession";
import { demoFunnelEnabled, demoSigningSecret } from "@/lib/demo/demoFlag";
import { createLogger } from "@/lib/observability/logger";
import { demoSampleAnswers } from "@/lib/jobs/demoSampleResume";
import { sharedDisplayScore } from "@/lib/jobs/displayScore";
import { withLockedFields } from "@/lib/jobs/lockedFields";
import { MASKED_COMPANY_PLACEHOLDER } from "@/lib/jobs/radarCompanies";
import { isDemoWindowOpen } from "@/lib/demo/demoWindow";
import { demoDummyScore } from "@/lib/demo/demoScore";
import { toDemoCard } from "@/lib/demo/demoCard";
import { readDemoSample } from "@/lib/demo/demoSample";
import { applyBaseVisibility } from "@/lib/jobs/searchFilters";
import { feedCursorSecret, readFeedTailCursor, signFeedTailCursor } from "@/lib/pagination/feedTailCursorSigning";
import {
  DEMO_CORPUS_COLUMNS,
  DEMO_CORPUS_MAX_PAGES,
  DEMO_CORPUS_PAGE_SIZE,
  DEMO_CORPUS_RATE_LIMIT,
  demoCorpusAnchorClause,
  demoCorpusJobId,
  demoCorpusRungClauses,
  demoCorpusRungs,
  demoCorpusScore,
  demoCorpusPagesUsed,
  nextDemoCorpusRung,
  takeDemoCorpusPage,
  toMaskedCorpusCard,
  type DemoCorpusRung,
} from "@/lib/demo/demoCorpusPage";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

const log = createLogger({ context: { route: "/api/jobs/demo" } });



/**
 * Stage marks for this route's Server-Timing (21 Dec 2026).
 *
 * The mint route has carried these since the 25.5s hang; this route is the other half of the funnel and had none. The
 * cost of that was measured, not hypothetical: the warm-up run on build f098977 recorded a 1.885s guest read and
 * nothing in the answer could say whether that was the rate-limit store, the corpus read or a cold start, so it took a
 * curl from outside to show the steady cost is 0.36-0.76s. Three lanes drew wrong conclusions from unmarked demo
 * endpoints in one week; a mark is the cheap permanent answer.
 *
 * Durations only, written on every answer, and they never change a status, a body or a cache directive. Marks
 * accumulate rather than replace, because the corpus path reads in a loop and the sum is the cost, not the last
 * iteration. Names: `session` the token verify, `sample` the pinned sample read, `rl` the shared rate limit and the
 * guest budget, `db` a corpus read, `total` the whole request.
 */
type Marks = Record<string, number>;

async function timed<T>(marks: Marks, name: string, work: () => PromiseLike<T>): Promise<T> {
  const started = Date.now();
  try {
    return await work();
  } finally {
    marks[name] = (marks[name] ?? 0) + (Date.now() - started);
  }
}
const NOT_FOUND = { error: "not_found" };

/**
 * The guest's demo budget, counted where the demo is actually used.
 *
 * Owner's call, 14 Dec: 40 used sessions per IP per hour, incremented on the read that returns rows rather than on the
 * mint, and deduped per (ip, category) so re-touring a category costs nothing. The property that matters: the whole
 * catalog is 23 categories, so a guest who explores every one of them in a sitting is never refused, with room to go
 * back. The ceiling that matters: 40 x 10 rows is 400 unmasked rows an hour against the 230 a full catalog sweep
 * yields, so harvesting is still bounded.
 *
 * Honest about what this is: with no Upstash the fallback counter lives in the process, so the limit is per instance,
 * not per IP - a scraper fans out across instances, and a guest is refused by whichever instance answers. While that
 * is true this is a courtesy throttle, not a guard. The real protection is the fifteen-minute token and the ten
 * ids it names.
 */
const DEMO_USED_SESSION_MAX = 40;
const DEMO_USED_SESSION_WINDOW_SECONDS = 3600;

/**
 * Nothing on this route is cacheable. The session names ten rows a guest may see unmasked for fifteen minutes;
 * a cached copy would outlive the token that authorised it, so every answer says so explicitly.
 */
const NO_STORE_HEADERS = { "cache-control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

/**
 * How long the guest corpus page may spend on its rung reads before it answers with what it already has (31 Dec 2026).
 *
 * Why this exists: this route had no request-level deadline of any kind. The rung loop below issues up to four Supabase
 * reads in series and every one of them was awaited with no bound, so a slow database held the whole page and the
 * reader sat on the feed skeleton. Measured on /demo, 31 Dec: feed_error waited_ms 32,705ms (session 01a2c9a4,
 * reason pool-timeout-fallback) and 17,681ms (session 01a2ca26, reason degraded), both from this endpoint, with nothing
 * on the server able to cut the wait short. The recommended route answers at 6.5s because it is wrapped in
 * withResponseDeadline; this one never was.
 *
 * 4000 bounds the READS, not the request: the session verify, the rate limit and the cursor signing are already marked
 * and cheap (0.36-0.76s for the whole request on a warm build), and a page that has spent its four seconds answers with
 * the rows it has rather than none. The wall is a race, not a cancellation - the losing query is left to finish and its
 * answer is dropped, because a Response cannot be un-sent and killing the query buys the reader nothing.
 */
export const DEMO_CORPUS_READ_BUDGET_MS = 4000;

/** This request's read budget: the constant, or a deployment's override (the suite sets it small). */
function corpusReadBudgetMs(cfEnv?: Record<string, any>): number {
  const raw = parseInt(getRuntimeEnv("DEMO_CORPUS_READ_BUDGET_MS", cfEnv) || "", 10);
  return Number.isFinite(raw) && raw > 0 ? raw : DEMO_CORPUS_READ_BUDGET_MS;
}

/** One rung read, given up on after `ms`, so a single slow query cannot hold the page. */
async function readWithin<T>(work: PromiseLike<T>, ms: number): Promise<{ value: T | null; timedOut: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wall = new Promise<{ value: null; timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ value: null, timedOut: true }), Math.max(1, ms));
  });
  try {
    return await Promise.race([
      Promise.resolve(work).then((value) => ({ value, timedOut: false as const })),
      wall,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Exactly the columns the card renders, and no description: the demo shows cards, and a lean row keeps the read small. */
const DEMO_COLUMNS = [
  "id",
  "title",
  "company",
  "company_id",
  "location",
  "salary_text",
  "salary_min",
  "salary_max",
  "currency",
  "salary_period",
  "remote",
  "is_remote",
  "remote_scope",
  "remote_eligibility",
  "job_type",
  "category",
  "country",
  "country_code",
  "posted_at",
  "first_seen_at",
  "role_category",
  "top_keywords",
  // Scoring inputs only: the sample profile is scored against the same fields the signed-in feed scores, and none of
  // these three reaches the payload (toDemoCard picks its own fields).
  "skills",
  "description",
  "experience_years_min",
  "experience_years_max",
  "apply_url",
  "logo_url",
  // The hosted company mark, which is where nearly every real logo actually lives. Selected here so a card can draw
  // it; the open/locked decision below is what decides whether it leaves the server.
  "companies(logo_url, domain)",
].join(", ");

/**
 * One row, in the shape the card reads.
 *
 * Owner, 15 Dec: the tour shows the top seven cards fully open - company, logo, place and pay - and the three beyond
 * the window keep the masking every other surface applies. `withLockedFields` is that masking, reused rather than
 * copied: it empties the place and the pay and sets `comp_masked: true`, so a masked row carries no real value for a
 * curious reader to find in the network response.
 */

/** What a row past the window sends in place of the employer: the feed's own mask, so every reader of a row knows it. */
const CLOSED_CARD_FIELDS = {
  company: MASKED_COMPANY_PLACEHOLDER, company_id: null, companyId: null, applyUrl: "", applyDestination: null,
  logo: null, logoUrl: null, companyLogoUrl: null, companyDomain: null,
};

/** The hosted mark on the company row, or null. Only a string counts; an embedded join that failed is undefined. */

/** The company's own domain, or null. Same shape and the same caution as the logo. */

/**
 * GET /api/jobs/demo?token=...            the ten rows, every card open (the tour)
 * GET /api/jobs/demo?token=...&id=<jobId> one row, and only if the token named it (after the pricing return)
 *
 * The token is the authority: an id outside it is not found, so a guest cannot ask this route for a job the demo did
 * not choose, and the fifteen-minute expiry bounds the window even for the ten it did.
 *
 * Answers: 404 {error:"not_found"} while the flag is off, 401 {error:"invalid_token"} for a missing, forged or
 * expired token, 404 {error:"not_in_session"} for an id the token does not name.
 */
/**
 * One guest corpus page: the demo's list after the pinned sample's own page runs out.
 *
 * Owner, 19 Dec: "List khatam nhi honi chyiye". The rows come from the live corpus with every identity field stripped
 * server-side (toMaskedCorpusCard), paged by a signed cursor so a position cannot be edited, and relaxed rung by rung
 * so a walk keeps going when the reader's own category runs out rather than ending. What a guest may see, and what
 * may never leave the server, is stated once in src/lib/demo/demoCorpusPage.ts.
 *
 * This is an unauthenticated read of the corpus, so it carries its own per-visitor limit and a per-session page cap.
 * Both are answered with 429 and a retryAfter, and neither is a silent truncation: a list that quietly stops is the
 * defect this whole cut exists to remove.
 */
async function serveGuestCorpusPage(args: {
  request: Request;
  cfEnv?: Record<string, any>;
  session: { category: string; ids: string[]; sessionId?: string };
  secret: string;
  cursorRaw: string;
  marks: Marks;
}): Promise<NextResponse> {
  const { request, cfEnv, session, secret, cursorRaw, marks } = args;

  const clientIp = getClientIpFromRequest(request);
  const limited = await timed(marks, "rl", () =>
    checkSharedRateLimit(
      `demo-corpus:ip:${clientIp}`,
      DEMO_CORPUS_RATE_LIMIT.maxRequests,
      DEMO_CORPUS_RATE_LIMIT.windowSeconds,
      () =>
        checkRateLimit(
          `demo-corpus:${clientIp}`,
          searchRateLimitStore,
          DEMO_CORPUS_RATE_LIMIT.maxRequests,
          DEMO_CORPUS_RATE_LIMIT.windowSeconds * 1000
        ),
      // The mint that preceded this read is the same visitor and the same cost guard, one round trip ago. Reusing its
      // decision is what makes the funnel pay one Supabase call instead of two.
      { shareDecisionAs: `demo-ip:${clientIp}` }
    )
  );
  if (!limited.allowed) {
    const retryAfter = Math.max(1, limited.retryAfter);
    log.info("demo corpus: per-visitor limit reached", { retryAfter });
    return NextResponse.json(
      { error: "rate_limited", retryAfter: retryAfter },
      { status: 429, headers: { ...NO_STORE_HEADERS, "retry-after": String(retryAfter) } }
    );
  }
  // Which path granted the allow this read reused, if it reused one (24 Dec). The mark says how many milliseconds the
  // reuse saved; this line says whether a store allowed it or the local counter did.
  if (limited.reusedDecisionFrom) {
    log.info("demo corpus: rate-limit decision reused", { grantedBy: limited.reusedDecisionFrom });
  }

  const cursorSecret = feedCursorSecret(cfEnv);
  const cursor = cursorRaw ? await readFeedTailCursor(cursorRaw, cursorSecret) : null;
  // A cursor we did not sign is not a position we guess at. Answering it as "no cursor" would serve the corpus from
  // its top again on every forged string, which reads to the reader as a list that repeats itself.
  if (cursorRaw && !cursor) {
    return json({ error: "invalid_cursor" }, 400);
  }

  // The cap is per session, so a walk is bounded rather than the demo. The key is derived from the session's own ids
  // and never from the raw token: the token is a credential, and a map of credentials is a map worth stealing.
  const sessionKey = await demoCorpusJobId(
    secret,
    session.sessionId || `${session.category}|${session.ids.join(",")}`
  );
  // Asked before the work, spent after it succeeds: a read that fails or finds nothing is not a page the reader used,
  // and charging for it is how a walk ends early for a reason the reader never sees.
  const pagesUsed = demoCorpusPagesUsed(sessionKey);
  if (pagesUsed >= DEMO_CORPUS_MAX_PAGES) {
    log.info("demo corpus: session page cap reached", { pages: pagesUsed });
    return json({ error: "page_limit", retryAfter: 0 }, 429);
  }

  const rungs = demoCorpusRungs(session.category);
  const cursorRung = cursor?.rung && (rungs as string[]).includes(cursor.rung) ? (cursor.rung as DemoCorpusRung) : null;
  let rung: DemoCorpusRung = cursorRung ?? rungs[0];
  let anchor: { at: string | null; id: string } | null = cursor ? { at: cursor.at, id: cursor.id } : null;

  const supabaseAdmin = getSupabaseAdminClient(cfEnv);
  const rows: any[] = [];
  let hasMore = true;
  // This page's read wall (31 Dec 2026): see DEMO_CORPUS_READ_BUDGET_MS. Checked before every rung read, so the loop
  // cannot start a read it has no room to wait for.
  const readDeadline = Date.now() + corpusReadBudgetMs(cfEnv);
  let cutShort = false;
  // Three rungs, so four passes fill a page even when the first two are dry at this anchor.
  for (let pass = 0; pass < 4 && rows.length < DEMO_CORPUS_PAGE_SIZE; pass += 1) {
    const room = readDeadline - Date.now();
    if (room <= 0) {
      cutShort = true;
      break;
    }
    const clauses = demoCorpusRungClauses(rung, session.category);
    if (clauses.unprovable) {
      // A rung whose complement this code cannot write would repeat rows the reader has already seen, so it is treated
      // as dry rather than served un-excluded.
      log.warn("demo corpus: rung has no provable complement, skipping", { rung });
      const next = nextDemoCorpusRung(rung, session.category);
      if (!next) { hasMore = false; break; }
      rung = next;
      anchor = null;
      continue;
    }

    const remaining = DEMO_CORPUS_PAGE_SIZE - rows.length;
    let query = supabaseAdmin.from("jobs").select(DEMO_CORPUS_COLUMNS);
    // The feed's own visibility predicate, not a second copy of it.
    query = applyBaseVisibility(query);
    if (clauses.positive) query = query.or(clauses.positive);
    for (const exclusion of clauses.exclusions) query = query.or(exclusion);
    const anchorClause = demoCorpusAnchorClause(anchor);
    if (anchorClause) query = query.or(anchorClause);
    const read = await readWithin(
      timed(marks, "db", async () =>
        query
          .order("posted_at", { ascending: false, nullsFirst: false })
          .order("id", { ascending: false })
          .limit(remaining + 1)
      ),
      room
    );
    if (read.timedOut) {
      // A rung read that outlived the page's budget stops the WALK, not the page: whatever the earlier rungs already
      // answered is served below, marked degraded. Throwing the rows away to punish a slow query is the failure this
      // wall exists to prevent.
      log.warn("demo corpus: rung read exceeded the page budget", { rung, roomMs: room });
      cutShort = true;
      break;
    }
    const { data, error } = read.value as { data: any; error: any };
    if (error) {
      log.error("demo corpus: read failed", { error: String(error?.message || error) });
      return json({ error: "read_failed" }, 503);
    }

    const batch = Array.isArray(data) ? data : [];
    const take = batch.slice(0, remaining);
    if (take.length) {
      rows.push(...take);
      const last = take[take.length - 1];
      anchor = { at: (last as any).posted_at ?? null, id: String((last as any).id) };
    }
    // One row more than the page means this rung has more below the anchor: the next page continues it.
    if (batch.length > take.length) {
      hasMore = true;
      break;
    }
    // An exact fill: the page is full and this rung may have more below its anchor. The rung must NOT advance here.
    // Advancing signs the cursor with the NEXT rung's name and THIS rung's last row, so the next page starts the new
    // rung below a row it never served - and every row of that rung above the anchor is lost for the walk. The suite
    // was green while that happened, because every paging case used a 31-row page or a short one and never an exact
    // fill; the pin for this is in demoRoutes.test.ts. Keeping the rung here costs one extra read when the rung is
    // actually dry at the anchor: the next page asks, gets nothing, and only then advances.
    if (rows.length >= DEMO_CORPUS_PAGE_SIZE) {
      hasMore = true;
      break;
    }
    // A rung that answered nothing at this anchor is where the list would have ended. It relaxes instead.
    const next = nextDemoCorpusRung(rung, session.category);
    if (!take.length) {
      if (!next) { hasMore = false; break; }
      rung = next;
      anchor = null;
      continue;
    }
    if (!next) {
      // The last rung answered what it had at this anchor. There may be more below it, so this is not an end: the next
      // page asks again and gets the honest answer, which is the only place this walk is allowed to report one.
      hasMore = true;
      break;
    }
    rung = next;
    anchor = null;
  }

  const jobs = await Promise.all(
    rows.map(async (row, index) =>
      toMaskedCorpusCard(row, { id: await demoCorpusJobId(secret, String(row.id)), score: demoCorpusScore(index) })
    )
  );

  if (!jobs.length) {
    if (cutShort) {
      // Nothing to serve and no room left to find any: a retryable refusal is the honest answer, because an empty list
      // would claim the corpus ended when this page never found out.
      return json({ error: "read_timeout", retryAfter: 2 }, 503);
    }
    // Only reachable when every rung is dry against the whole corpus, which means there is no visible row left to
    // serve. An honest end here beats a loop that re-serves rows the reader has already seen - and it costs the
    // reader no page, because there was nothing to charge for.
    return json({ jobs: [], nextCursor: null, hasMore: false });
  }

  takeDemoCorpusPage(sessionKey);

  const lastRow: any = rows[rows.length - 1];
  const nextCursor = await signFeedTailCursor(
    { at: lastRow?.posted_at ?? null, id: String(lastRow?.id), rung },
    cursorSecret
  );

  const budgeted = await spendGuestReadBudget(request, session, marks);
  if (budgeted) return budgeted;

  // A cut page keeps its rows and says so: `degraded` is what the demo tail prints its one line from, and `hasMore`
  // stays true because the walk stopped short rather than ended - the cursor is the position it stopped at.
  return cutShort
    ? json({ jobs, nextCursor, hasMore: true, degraded: "read-timeout" })
    : json({ jobs, nextCursor, hasMore });
}

/**
 * The guest's read budget, spent on the read that actually returns rows.
 *
 * It lives in a function because two paths return rows: a guest token served from the pinned sample, and a signed-in
 * token served from the corpus. Both spend it; a path that returns rows without spending would make the ceiling
 * optional.
 */
async function spendGuestReadBudget(
  request: Request,
  session: { category?: string | null },
  marks: Marks
): Promise<NextResponse | null> {
  // Counted here, on the read that actually returns rows, so a mint the guest abandons costs nothing.
  // The guest budget is a guest guard. A signed-in reader's window is bounded by the token and by the account's own
  // one-demo record, not by an IP, and a shared office IP must not spend another reader's demo.
  // A session with no category has no per-category bucket, and is the one shape the budget does not count: the tour
  // only ever mints a category, so this is a caller with nothing to dedupe on rather than a way to spend nothing.
  if (!session.category) {
    return null;
  }
  const clientIp = getClientIpFromRequest(request);
  // One bucket for the whole demo when the session names no category: the guest budget is per IP, and the per-category
  // dedupe only ever existed to make re-touring a category free.
  const budgetCategory = session.category || "all";
  const firstUseOfCategory = await timed(marks, "rl", () =>
    checkSharedRateLimit(
      `demo-used:ip:${clientIp}:cat:${budgetCategory}`,
      1,
      DEMO_USED_SESSION_WINDOW_SECONDS,
      // Same key string as the shared counter, prefixed: the bare client IP is what the mint route's memory fallback
      // already uses, and sharing it would count mints as used sessions.
      () =>
        checkRateLimit(
          `demo-used:${clientIp}:cat:${budgetCategory}`,
          searchRateLimitStore,
          1,
          DEMO_USED_SESSION_WINDOW_SECONDS * 1000
        )
    )
  );
  if (firstUseOfCategory.allowed) {
    const budget = await timed(marks, "rl", () => checkSharedRateLimit(
      `demo-used:ip:${clientIp}`,
      DEMO_USED_SESSION_MAX,
      DEMO_USED_SESSION_WINDOW_SECONDS,
      () =>
        checkRateLimit(
          `demo-used:${clientIp}`,
          searchRateLimitStore,
          DEMO_USED_SESSION_MAX,
          DEMO_USED_SESSION_WINDOW_SECONDS * 1000
        )
    ));
    if (!budget.allowed) {
      const retryAfter = Math.max(1, budget.retryAfter);
      log.info("demo read: used-session budget reached", { retryAfter });
      return NextResponse.json(
        // Spelled out, not shorthand: the error-shape guard parses these literals and cannot read a shorthand
        // property, so `retryAfter` alone fails the build with "unanalyzable object literal syntax".
        { error: "rate_limited", retryAfter: retryAfter },
        { status: 429, headers: { ...NO_STORE_HEADERS, "retry-after": String(retryAfter) } }
      );
    }
  }
  return null;
}

async function readDemo(request: Request, marks: Marks): Promise<Response> {
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
  } catch {}

  if (!demoFunnelEnabled(cfEnv)) {
    return json(NOT_FOUND, 404);
  }

  const secret = demoSigningSecret(cfEnv);
  if (!secret) {
    log.error("demo read: no signing secret in the environment");
    return json({ error: "not_configured" }, 503);
  }

  const url = new URL(request.url);
  const session = await timed(marks, "session", () => verifyDemoSession(url.searchParams.get("token") || "", { secret }));
  if (!session) {
    return json({ error: "invalid_token" }, 401);
  }

  const wantedId = (url.searchParams.get("id") || "").trim();
  if (wantedId && !session.ids.includes(wantedId)) {
    return json({ error: "not_in_session" }, 404);
  }
  const wanted = wantedId ? [wantedId] : session.ids;

  // A guest token is served from the pinned sample, and from nothing else - and this branch sits above the corpus
  // query on purpose, so a guest read never constructs the admin client at all. A branch placed below the query would
  // still run it and throw the answer away, which is the shape this code had until the keeper caught it: the payload
  // looked right and every guest read still hit the jobs table.
  if (session.guest) {
    // The corpus page, asked for either by name (`corpus=1`, the call that follows the sample's own page) or by the
    // cursor the previous corpus page handed back. The sample page itself never needs either.
    const cursorRaw = (url.searchParams.get("cursor") || "").trim();
    if (cursorRaw || url.searchParams.get("corpus") === "1") {
      return serveGuestCorpusPage({
        request,
        cfEnv,
        session: { category: session.category, ids: session.ids, sessionId: session.sessionId },
        secret,
        cursorRaw,
        marks,
      });
    }
    const sample = await timed(marks, "sample", async () => readDemoSample(cfEnv));
    if (!sample) return json(NOT_FOUND, 404);
    const stored = new Map(sample.rows.map((row) => [row.id, row]));
    // SPEC 22 (29 Dec 2026): a token minted before the field existed carries no window, and the old fallback opened
    // every card in the request - so a stale cookie saw the whole demo unmasked, in the one place the product promises
    // a guest three-ish open cards. The fallback is the guest window the mint would have written, never the size of
    // the request. A token that carries a number is honoured exactly, including 0: the mint never writes 0, so a 0
    // that arrives is a narrow window and not a request for everything.
    const openCardsForGuest = typeof session.openCards === "number" ? session.openCards : Math.min(DEMO_GUEST_OPEN_IDS, wanted.length);
    const guestJobs = wanted
      .filter((id) => stored.has(id))
      .map((id) => {
        const row = stored.get(id)!;
        // The window is the only thing that opens a guest row, and naming one id does not get around it: a guest has no
        // post-pricing return - that single-row read is the signed-in reader's - so the token's openCards is the whole
        // instrument for identity here.
        // The position is the row's place in the token, never its place in this request. Read off the request, a
        // `&id=` for the fourth card arrives as index 0 and comes back open, which is the mask defeated one id at a
        // time by a guest who can read the ids out of its own token.
        const index = session.ids.indexOf(id);
        const open = isDemoWindowOpen(index, openCardsForGuest);
        // One builder: the sample stores the corpus row, so the guest card is toDemoCard's output. The apply link is
        // blanked here as well as deleted from the stored row, so a stale sample written before that deletion cannot
        // put a URL in front of a guest.
        // The mask is the same function every other surface applies, not a copy: a closed row leaves the server with no
        // place, no pay and `comp_masked: true`, so the card blurs the employer too. Until 19 Dec this branch nulled the
        // logo fields alone, and a guest row reached the card with its place and pay intact and comp_masked false - the
        // card then read the row as one the server had opened.
        const card: any = withLockedFields(
          { ...toDemoCard(row.row), applyUrl: "", applyDestination: null },
          true,
          open
        );
        if (!open) Object.assign(card, CLOSED_CARD_FIELDS);
        // Owner, 19 Dec: the dummy score is not an identity field, so the mask does not withhold it. Gating it on the
        // window is what left a guest's three cards with no score at all - every one of them is closed, so every score
        // came back null and the tour's first step had nothing to point at. The number prints on every guest row, and
        // the company, the logo, the place and the pay stay withheld.
        return { ...card, score: demoDummyScore(index) };
      });
    if (guestJobs.length === 0) return json(NOT_FOUND, 404);
    const limited = await spendGuestReadBudget(request, session, marks);
    if (limited) return limited;
    // `corpus: true` is the sample page saying the list does not end here: the next call is `corpus=1`, and every page
    // after it carries the cursor this one does not have yet. Nothing in this response promises how many pages follow.
    return json({ jobs: guestJobs, corpus: true });
  }

  const supabaseAdmin = getSupabaseAdminClient(cfEnv);
  const { data, error } = await timed(marks, "db", async () => supabaseAdmin.from("jobs").select(DEMO_COLUMNS).in("id", wanted));
  if (error) {
    log.error("demo read: row query failed", { error: String((error as any)?.message || error) });
    return json({ error: "query_failed" }, 500);
  }

  // The token's order is the tour's order: the first id is the row the post-pricing step leaves open.
  const byId = new Map<string, any>(((data || []) as any[]).map((row) => [row.id, row]));
  // Owner, 14 Dec: the demo scores each row against the fixed sample profile held server-side (src/lib/jobs/
  // demoSampleResume.ts), through the same scorer the signed-in feed uses, so a guest sees the score the product
  // sells. Only the number leaves this route: the answers are built here, used here and dropped.
  const scoredAt = Date.now();
  // Owner, 15 Dec: the ten are no longer all from one category, so each row is scored against the sample profile for
  // its own field. A single profile over a mixed set is the thing the fixture file forbids - it would show an honest
  // but discouraging number to every row outside that one field.
  const scoreOf = (row: any): number | null => {
    try {
      const score = sharedDisplayScore(row, demoSampleAnswers(row?.category ?? session.category), true, scoredAt);
      return typeof score === "number" && Number.isFinite(score) ? score : null;
    } catch {
      return null;
    }
  };
  /**
   * Owner, 16 Dec 2026 (app chat): "demo demo ka score jo hoga wo dummy rakhna".
   *
   * The token says which numbers this tour may carry, and the mint decided it from the account's own resume. A dummy
   * tour never reaches the scorer at all: no sample profile is built, nothing is computed, and the row gets a constant
   * from src/lib/demo/demoScore.ts. That is the difference between a placeholder and a real computation presented as
   * the reader's own score, which is the thing the owner ruled out.
   */
  const scoreForRow = (row: any, index: number): number | null =>
    session.scoreMode === "dummy" ? demoDummyScore(index) : scoreOf(row);

  // The token's order is the tour's order, so the window is a position in that order. A single-row read is the
  // post-pricing return, where the one row the demo leaves open is the row it asked for: never masked.
  const singleRow = Boolean(wantedId);
  const openCards = typeof session.openCards === "number" ? session.openCards : Math.min(DEMO_GUEST_OPEN_IDS, wanted.length);
  const jobs = wanted.filter((id) => byId.has(id)).map((id, index) => {
    const open = singleRow || isDemoWindowOpen(index, openCards);
    const card: any = withLockedFields(toDemoCard(byId.get(id)), true, open);
    // Owner, 15 Dec: the mark is delivered only to the rows the demo already authorizes to show identity. A masked
    // row carries no logo and no domain, including for a company whose mark we do host, so there is nothing in the
    // response to read behind the card. This does not touch which rows are open, the window, or the mask timing:
    // `open` above is the only thing that decides, exactly as it did before.
    if (!open) Object.assign(card, CLOSED_CARD_FIELDS);
    return {
      ...card,
      // Same rule as the guest branch: a row past the window carries no score.
      score: open ? scoreForRow(byId.get(id), index) : null,
    };
  });
  if (jobs.length === 0) {
    return json({ error: "no_demo_jobs" }, 404);
  }

  const limited = await spendGuestReadBudget(request, session, marks);
  if (limited) return limited;
  return json({ jobs });
}

/**
 * GET /api/jobs/demo
 *
 * The handler is `readDemo`; this wraps it so every answer - a page of cards, a 401, a 404, a 429 - carries the same
 * stage marks the mint route carries. Nothing about the answer changes: the body, the status and every directive the
 * inner handler set are passed through untouched, and only a `server-timing` header is added.
 */
export async function GET(request: Request): Promise<Response> {
  const started = Date.now();
  const marks: Marks = {};
  const response = await readDemo(request, marks);
  const headers = new Headers(response.headers);
  const parts = Object.entries(marks).map(([name, ms]) => `${name};dur=${Math.round(Math.max(0, ms))}`);
  headers.set("server-timing", [...parts, `total;dur=${Date.now() - started}`].join(", "));
  return new Response(response.body, { status: response.status, headers });
}
