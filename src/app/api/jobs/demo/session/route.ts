import { NextResponse } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { checkRateLimit, getClientIpFromRequest, getRuntimeEnv, getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { checkRedisRateLimit } from "@/lib/api/redisRateLimit";
import {
  SHARED_DECISION_REUSE_MS,
  checkSharedRateLimit,
  recordSharedDecision,
  searchRateLimitStore,
} from "@/lib/api/sharedRateLimit";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { DEMO_GUEST_MAX_IDS, DEMO_GUEST_OPEN_IDS, DEMO_SESSION_MAX_IDS, mintDemoSession } from "@/lib/demo/demoSession";
import { demoScoreModeFor } from "@/lib/demo/demoScoreMode";
import { pickFromSample, readDemoSample } from "@/lib/demo/demoSample";
import {
  DEMO_DEFAULT_CATEGORY,
  DEMO_OPEN_CARD_COUNT,
  DEMO_TOUR_STARTED_KEY,
  DEMO_DUMMY_FINISHED_KEY,
  demoTourStateFromMetadata,
  isDemoTourLive,
} from "@/lib/demo/demoWindow";
import { demoFunnelEnabled, demoSigningSecret } from "@/lib/demo/demoFlag";
import { createLogger } from "@/lib/observability/logger";
import { withResponseDeadline } from "@/lib/api/responseDeadline";
import { LEGACY_MASKED_COMPANY_LABEL, MASKED_COMPANY_PLACEHOLDER } from "@/lib/jobs/radarCompanies";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

const log = createLogger({ context: { route: "/api/jobs/demo/session" } });



/**
 * A flood guard on minting, not the guest's budget.
 *
 * The old shape counted every mint, ten per ten minutes, and it refused the eleventh category pick - which a curious
 * guest reaches in one sitting, because the tour invites them to go back and pick again. Live on 14 Dec that read to
 * the owner as "engineering is still broken": the guest was dropped back on the category list with a line.
 *
 * So the guest budget moved to where a session is actually used (DEMO_USED_SESSION_* in the read route): a category
 * that returns rows counts once per window, and re-touring a category is free. What is left here is the cost guard -
 * every mint is a Supabase id query, an auth check and an HMAC on a public route - set far above anything a guest
 * does and below anything a scraper wants. Owner's call, 14 Dec: 40 used sessions per IP per hour, and no human
 * should ever meet the mint guard.
 */
const DEMO_SESSION_RATE_LIMIT = { maxRequests: 60, windowSeconds: 3600 };

/**
 * How long the mint may wait on the rate-limit store, and how long the whole mint may take.
 *
 * Measured live on 20 Dec 2026: a guest load's `/api/jobs/demo/session` call hung for 25,555ms, the page showed "The
 * demo could not load just now" with nothing on it, and pressing Try again answered in 747ms. Thirteen mints measured
 * afterwards ran 0.80-1.41s. The call that hung is the shared rate-limit RPC, and nothing in front of it had a
 * timeout - not this route, not the demo page, and supabase-js sets none of its own - so a stuck connection could run
 * past every budget the app does set (the 15s statement timeout, the 20s radar fetch) and hold the funnel's first
 * screen open until the platform killed it.
 *
 * 2000ms is the store's budget: the healthy mint is 0.85s, so a store that has not answered in two seconds is stuck
 * rather than slow, and the mint carries on with the in-memory limiter `checkSharedRateLimit` already falls back to
 * when the store fails fast. 3000ms is the whole request: above the store's budget and the healthy path, and short
 * enough that the guest sees the page's own retry state ("The demo could not load just now. Try again in a moment.")
 * rather than a spinner. Both decisions fail toward the demo, because the demo is the funnel's first screen and a
 * rate-limit store outage is not a reason to withhold it - the guard this route carries is a cost guard, and the
 * in-memory limiter still applies it.
 */
const DEMO_RATE_LIMIT_BUDGET_MS = 2000;

/**
 * The Redis limiter is off unless the host says exactly "true" (registry: src/lib/flags/flags.ts).
 *
 * Off by default on purpose. It removes the ~1s Supabase round trip from every guest mint (see
 * src/lib/api/redisRateLimit.ts for the measurement), but while Redis is down the limit degrades from global to
 * per-isolate - a loosening of an abuse guard, which is the owner's decision rather than a deploy's.
 */
function demoRateLimitRedisEnabled(cfEnv?: Record<string, any>): boolean {
  return getRuntimeEnv("DEMO_RATE_LIMIT_REDIS_ENABLED", cfEnv) === "true";
}
const DEMO_MINT_DEADLINE_MS = 3000;

/**
 * The mint's stage timings, for the route's `Server-Timing`.
 *
 * Added because the 25.5s hang on 20 Dec 2026 could not be attributed from outside: the route answered nothing for the
 * whole call, so there was no header to read and no way to tell the rate-limit store from the auth lookup from the
 * mint. One mark per stage, written whether the stage succeeds or throws, so the next occurrence names its own cause
 * instead of costing another evening of measurements.
 *
 * Names are short on purpose: `rl` the shared rate limit (store plus the in-memory fallback when it times out), `auth`
 * the reader's lookup, `mint` the token, `total` the whole request. The page reads none of it; it is for a live check.
 */
type MintTimings = { marks: string[] };

async function timed<T>(timings: MintTimings, name: string, work: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    return await work();
  } finally {
    timings.marks.push(`${name};dur=${Date.now() - started}`);
  }
}

/** Off is a 404, not a 403: while the funnel is dark the route does not exist, which is what the client falls back on. */
const NOT_FOUND = { error: "not_found" };

/**
 * Nothing on this route is cacheable. The session names ten rows a guest may see unmasked for fifteen minutes;
 * a cached copy would outlive the token that authorised it, so every answer says so explicitly.
 */
const NO_STORE_HEADERS = { "cache-control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

/** The category the tour picked, as the catalog hands it back. Nothing else is accepted, and nothing is guessed. */
function readCategory(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const category = value.trim().toLowerCase();
  if (!category || category.length > 64) return null;
  if (!/^[a-z0-9][a-z0-9 _\-/&+.]*$/.test(category)) return null;
  return category;
}

/**
 * The reader behind this request, or null.
 *
 * Owner, 15 Dec: the demo now runs AFTER sign-up, onboarding and the resume upload, so a session is the normal case
 * and this is the reader the demo belongs to - not a reason to refuse it. It is still returned rather than asserted,
 * because the guest path is only retired once its entrance is (patch A), and a mint with no reader has to keep
 * working until then.
 */
async function signedInUser(request: Request, supabaseAdmin: any): Promise<{ id: string; metadata: any } | null> {
  const header = request.headers.get("authorization") || request.headers.get("Authorization");
  if (header && header.startsWith("Bearer ")) {
    const token = header.slice("Bearer ".length).trim();
    if (token) {
      try {
        const { data } = await supabaseAdmin.auth.getUser(token);
        if (data?.user) return { id: data.user.id, metadata: data.user.user_metadata ?? {} };
      } catch {}
    }
  }
  try {
    const { createClient } = await import("@/lib/supabase/server");
    const client = await createClient();
    const { data } = await client.auth.getUser();
    if (data?.user) return { id: data.user.id, metadata: data.user.user_metadata ?? {} };
  } catch {}
  return null;
}

/**
 * How wide the signed-in mint looks for rows before it gives up on logos.
 *
 * Owner, 15 Dec: "har card pe real company logo hona chahiye, warna scammy lagta he". Four of the newest ten carried
 * one, so the newest ten is not a pool - it is a sample. This is the window the logo preference is allowed to search
 * inside one category, and it is a read of ids and logo columns only.
 */
const SIGNED_IN_POOL = 600;

/**
 * Company names that are a mask, not a company.
 *
 * Owner, 15 Dec: "demo me real companies, real logo, real data dikhao taki scammy na lage". A card that says
 * "Verified Employer" is the guest feed's mask, and a demo built out of masks is the thing he is objecting to.
 */
const PLACEHOLDER_COMPANIES = new Set([
  // Both spellings come from the module that owns the mask, lowercased here because this set is matched in lowercase
  // (issue 4493: the view still substitutes the legacy one).
  MASKED_COMPANY_PLACEHOLDER.toLowerCase(),
  LEGACY_MASKED_COMPANY_LABEL.toLowerCase(),
  "confidential",
  "confidential company",
  "undisclosed",
  "n/a",
  "unknown",
]);

/**
 * The hosted logo path, and the same-origin mirror directory.
 *
 * Owner, 15 Dec: the demo is the one place a reader is meant to see the product working, so a letter tile there undoes
 * the point. Only a logo we host counts as a logo. The resolver's Google favicon fallback
 * (https://www.google.com/s2/favicons?...) is a real URL and a blocked image: the CSP's img-src allows self, data,
 * blob, unavatar.io, t3.gstatic.com, *.googleusercontent.com and *.supabase.co, not google.com. Measured live on
 * 15 Dec, careermonke demo 1247: every demo card rendered a letter tile from rows whose only logo was that favicon.
 *
 * Kept in step with CompanyLogo's own rule (HOSTED_LOGO_PATH / MIRROR_LOGO_PATH); this is the server-side copy, so the
 * mint stops calling a favicon a logo in the first place.
 */
const HOSTED_LOGO_PATH = "/storage/v1/object/public/company-logos/";
const MIRROR_LOGO_PATH = "/company-logos-static/";

/** Not exported: a Route file may only export handlers and route config, and Next.js rejects anything else. */
function isHostedLogoUrl(url: unknown): boolean {
  if (typeof url !== "string") return false;
  const value = url.trim();
  if (value.length < 8) return false;
  if (value.startsWith(MIRROR_LOGO_PATH)) return true;
  try {
    return new URL(value).pathname.startsWith(HOSTED_LOGO_PATH);
  } catch {
    return false;
  }
}

/** Hosts the CSP's img-src already allows, so a mark served from one of them really renders. */
const CSP_ALLOWED_IMAGE_HOSTS = ["unavatar.io", "t3.gstatic.com"];

/**
 * How good a row's logo is for the demo, in the order the card experiences it.
 *
 * 2 - a logo we host: it renders.
 * 1 - no logo at all, or one the CSP allows: the card may still find a mirrored same-origin file, and an empty slot
 *     never promises a mark it cannot show.
 * 0 - a URL the CSP blocks, which is the resolver's Google favicon fallback: the card tries, the browser refuses, and
 *     a letter tile is the only thing that can appear. Measured live on 15 Dec: every demo card did exactly that.
 */
function demoLogoRank(url: unknown): 0 | 1 | 2 {
  if (isHostedLogoUrl(url)) return 2;
  if (typeof url !== "string" || !url.trim()) return 1;
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    if (CSP_ALLOWED_IMAGE_HOSTS.includes(host) || host.endsWith(".googleusercontent.com") || host.endsWith(".supabase.co")) {
      return 1;
    }
  } catch {
    return 1;
  }
  return 0;
}

/**
 * The owner's bar for one of the ten: a real, identifiable company with a real hosted logo and real values.
 *
 * Hard requirements, because he asked for no padding: a hosted logo, a company name that is not a mask, a place, and
 * a category. Salary is preferred rather than required - "salary where the board published one" - so a row that
 * published none is still real, and the ranking below puts the rows that did publish one first.
 */
function isRealRow(row: any): boolean {
  const company = typeof row?.company === "string" ? row.company.trim() : "";
  const location = typeof row?.location === "string" ? row.location.trim() : "";
  // The hosted mark is on the company row far more often than on the job row (435,224 of 687,426 active jobs carry
  // a company mark, 17,306 carry a job-level one), so the requirement reads the company mark first and keeps the job
  // column as the fallback it has always been.
  const logo = hostedCompanyLogo(row) ?? (typeof row?.logo_url === "string" ? row.logo_url.trim() : "");
  const category = typeof row?.category === "string" ? row.category.trim() : "";
  if (demoLogoRank(logo) !== 2) return false;
  if (company.length < 2 || PLACEHOLDER_COMPANIES.has(company.toLowerCase())) return false;
  if (location.length < 2 || PLACEHOLDER_COMPANIES.has(location.toLowerCase())) return false;
  return category.length > 0;
}

/** The company's hosted mark as a plain string, or null. Only the column the card can actually draw. */
function hostedCompanyLogo(row: any): string | null {
  const logo = row?.companies?.logo_url;
  return typeof logo === "string" && logo.trim() ? logo.trim() : null;
}

/**
 * The ten a signed-in reader's demo shows: their own rows where possible, and a real logo ahead of everything else.
 *
 * Preference, in the owner's order (15 Dec): a hosted logo first, then company + location + salary, then the order the
 * rows arrived in - which for the requested ids is the reader's own score order, so their best matches lead the tour.
 * The pool is their requested ids plus, when those cannot fill ten, the newest rows of the default category.
 */
async function pickTen(
  supabaseAdmin: any,
  category: string | null
): Promise<{ ids: string[]; scanned: number; qualified: number; error?: string }> {
  const columns = "id, logo_url, company, location, salary_min, salary_max, salary_text, category, companies(logo_url, domain)";
  const read = async (requireDetails: boolean) => {
    let query = supabaseAdmin
      .from("jobs")
      .select(columns)
      .or(VISIBLE_SOURCE_FILTER)
      .eq("status", "active")
      .eq("is_active", true);
    if (category) query = query.eq("category", category);
    if (requireDetails) {
      query = query
        .not("company", "is", null)
        .neq("company", "")
        .not("location", "is", null)
        .neq("location", "")
        .or("salary_min.not.is.null,salary_max.not.is.null,salary_text.not.is.null");
    }
    return query.order("posted_at", { ascending: false, nullsFirst: false }).limit(SIGNED_IN_POOL);
  };

  const detailed = await read(true);
  if (detailed.error) {
    log.warn("demo session: detail-preferring query failed, using the plain newest", {
      error: String((detailed.error as any)?.message || detailed.error),
    });
  }
  let rows: any[] = detailed.error ? [] : ((detailed.data || []) as any[]);
  if (rows.length < DEMO_SESSION_MAX_IDS) {
    const plain = await read(false);
    if (plain.error) {
      if (!rows.length) {
        log.error("demo session: id query failed", {
          category: category ?? null,
          error: String((plain.error as any)?.message || plain.error),
        });
        return { ids: [], scanned: 0, qualified: 0, error: "query_failed" };
      }
      log.warn("demo session: plain query failed, keeping the detailed rows", {
        error: String((plain.error as any)?.message || plain.error),
      });
    } else {
      const seen = new Set(rows.map((row) => row?.id));
      for (const row of ((plain.data || []) as any[])) {
        if (row?.id && !seen.has(row.id)) {
          seen.add(row.id);
          rows.push(row);
        }
      }
    }
  }

  // Owner, 15 Dec: a real hosted logo ahead of everything else, then the rows that published a salary, then the order
  // the rows arrived in (newest first). The rest still fill the ten - the owner's ask is ten cards, and a row without a
  // logo is worth less than an empty slot, so it comes after every real one rather than instead of one.
  const hasSalary = (row: any) => Boolean(row.salary_min ?? row.salary_max ?? row.salary_text);
  const ordered = rows
    .map((row, index) => ({ row, index, rank: demoLogoRank(hostedCompanyLogo(row) ?? row?.logo_url) }))
    .sort((a, b) => b.rank - a.rank || Number(hasSalary(b.row)) - Number(hasSalary(a.row)) || a.index - b.index)
    .slice(0, DEMO_SESSION_MAX_IDS)
    .map((entry) => entry.row);
  return {
    ids: ordered.map((row) => row.id).filter(Boolean),
    scanned: rows.length,
    qualified: rows.filter(isRealRow).length,
  };
}

/**
 * POST /api/jobs/demo/session
 *
 * Mints the demo session: ten active rows for one category, named by a signed token that lasts fifteen minutes.
 * The ids are chosen here and never again, so the tour and the post-pricing return are guaranteed to be the same
 * ten; the read route serves only what this token names.
 *
 * Answers: 404 {error:"not_found"} while the flag is off, 401 {error:"signed_in"} for a reader with a session,
 * 400 {error:"bad_category"} for input this route will not query with, 404 {error:"no_demo_jobs"} when the category
 * has nothing active behind it, 503 {error:"not_configured"} when the signing secret is missing.
 */
async function mintSession(request: Request, timings: MintTimings): Promise<Response> {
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
    log.error("demo session: no signing secret in the environment");
    return json({ error: "not_configured" }, 503);
  }

  let body: any = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  // Owner, 15 Dec: "View jobs ke baad catagory mat dikhaoo". There is no chooser to answer any more, so no category is
  // the normal request and the route opens the biggest bucket itself. A category that is present but unusable is still
  // refused: that is a caller sending something this route will not query with, not a guest with no preference.
  const rawCategory = body?.category;
  const categoryGiven = rawCategory !== undefined && rawCategory !== null && rawCategory !== "";
  const category = categoryGiven ? readCategory(rawCategory) : DEMO_DEFAULT_CATEGORY;
  if (!category) {
    return json({ error: "bad_category" }, 400);
  }

  const clientIp = getClientIpFromRequest(request);
  const localLimit = () =>
    checkRateLimit(
      clientIp,
      searchRateLimitStore,
      DEMO_SESSION_RATE_LIMIT.maxRequests,
      DEMO_SESSION_RATE_LIMIT.windowSeconds * 1000
    );
  // A store that never answers is the one failure the route's own fallback cannot reach: `checkSharedRateLimit` waits
  // on the RPC, so its in-memory branch only runs once that RPC settles. The budget makes it settle, and the expiry
  // answer is the fallback's answer - the same limiter, applied locally - rather than an unconditional allow.
  const limit = await timed(timings, "rl", async () => {
    // Redis first when the flag is on: one atomic EVAL instead of the ~1s RPC. A null answer means the store could not
    // decide (off, failed, or past its 250ms budget) and the path below is exactly what ran before this existed.
    if (demoRateLimitRedisEnabled(cfEnv)) {
      const redisLimit = await checkRedisRateLimit({
        key: `rl:demo-session:ip:${clientIp}`,
        maxRequests: DEMO_SESSION_RATE_LIMIT.maxRequests,
        windowSeconds: DEMO_SESSION_RATE_LIMIT.windowSeconds,
      });
      if (redisLimit) {
        // Redis answered for this visitor, so the read that follows has no Supabase decision to inherit: record this
        // allow under the same identity and window the Supabase path records, and the funnel still pays one round trip.
        // A refusal is never recorded - it has to be asked again every time.
        if (redisLimit.allowed) recordSharedDecision(`demo-ip:${clientIp}`, "store", SHARED_DECISION_REUSE_MS);
        return redisLimit;
      }
    }
    const sharedLimit = await withResponseDeadline<
      Awaited<ReturnType<typeof checkSharedRateLimit>> | null
    >(
      () =>
        checkSharedRateLimit(
          `demo-session:ip:${clientIp}`,
          DEMO_SESSION_RATE_LIMIT.maxRequests,
          DEMO_SESSION_RATE_LIMIT.windowSeconds,
          localLimit,
          // The read that follows this mint within seconds is the same visitor paying the same cost guard's round trip
          // again (docs/perf/supabase-call-latency.md: about a second per Supabase call). One identity, one decision.
          { shareDecisionAs: `demo-ip:${clientIp}` }
        ),
      DEMO_RATE_LIMIT_BUDGET_MS,
      (elapsedMs) => {
        log.warn("demo session: rate-limit store did not answer in budget; using the in-memory limiter", {
          budgetMs: DEMO_RATE_LIMIT_BUDGET_MS,
          elapsedMs,
        });
        return null;
      }
    );
    return sharedLimit ?? (await localLimit());
  });
  if (!limit.allowed) {
    log.info("demo session: mint rate limited", { retryAfter: limit.retryAfter });
    return NextResponse.json(
      { error: "rate_limited", retryAfter: Math.max(1, limit.retryAfter) },
      { status: 429, headers: { ...NO_STORE_HEADERS, "retry-after": String(Math.max(1, limit.retryAfter)) } }
    );
  }

  const supabaseAdmin = getSupabaseAdminClient(cfEnv);

  // Owner, 15 Dec: "View jobs ke baad sign up ke baad onboarding and resume upload then demo then pricing page". The
  // demo is the signed-in reader's, and it is theirs once: the account records it when the tour finishes
  // (/api/demo/post-onboarding), and a recorded account gets no second window. The fifteen-minute token is the whole
  // window, so the paywall resumes on its own.
  const reader = await timed(timings, "auth", () => signedInUser(request, supabaseAdmin));
  if (reader) {
    // Owner, 16 Dec 2026: one account runs this tour twice - the dummy one before payment, the real one after the
    // resume - so "already demoed" has to ask about the tour being asked for, not about tours in general. Reading it
    // the other way is what would block the real tour with the dummy's stamp, which is exactly what he ruled out
    // ("after signup the same follow-up screen comes back, with real data").
    const scoreMode = await demoScoreModeFor(supabaseAdmin, reader.id);
    const finishedKey = scoreMode === "dummy" ? DEMO_DUMMY_FINISHED_KEY : "post_onboarding_demo_at";
    const finishedAt = reader.metadata?.[finishedKey];
    if (typeof finishedAt === "string" && finishedAt) {
      return json({ error: "already_demoed" }, 403);
    }
    // Owner, 15 Dec: the ten are the route's, never the page's. A client list was honoured here for one afternoon and
    // it is what made a three-row page produce a three-row demo; the server picks from its own pool instead, so the
    // same request answers ten whether the page sent three ids, none, or a list from an older build.
    // Owner, 19 Dec 2026 (app chat): "catagory choose then view demo me 5" - the five belong to the category the
    // reader picked. This branch used to pass DEMO_DEFAULT_CATEGORY, which was right only while there was no chooser
    // (owner, 15 Dec: "View jobs ke baad catagory mat dikhaoo"); the chooser came back on 16 Dec and this call kept
    // opening the biggest bucket, so a signed-in reader who picked Sales toured Engineering. `category` is already the
    // validated pick (readCategory above, the default when the body names none), so it is what the pool is asked for.
    const picked = await pickTen(supabaseAdmin, category);
    if (!picked.ids.length) {
      return json({ error: "no_demo_jobs" }, 404);
    }
    // One writer for "the tour is in progress": the start is recorded here, in the same call that signs the ten ids.
    // The finished stamp is the clearer's job (/api/demo/post-onboarding), and nothing else writes either key. The
    // reader below then decides how many cards the token opens, so the read route never has to ask who is asking - the
    // signed token carries the answer, and it dies with the fifteen minutes it was minted for.
    const startedAt = new Date().toISOString();
    try {
      const adminAuth = (supabaseAdmin as any)?.auth?.admin;
      if (adminAuth?.updateUserById) {
        const { error: startError } = await adminAuth.updateUserById(reader.id, {
          // Merged, never replaced: this is the account's whole metadata object, not a column.
          user_metadata: { ...(reader.metadata || {}), [DEMO_TOUR_STARTED_KEY]: startedAt },
        });
        if (startError) {
          log.warn("demo session: could not record the tour start", { error: String(startError?.message || startError) });
        }
      }
    } catch (err: any) {
      log.warn("demo session: tour start write threw", { error: String(err?.message || err) });
    }
    // Read back through the one reader rather than assumed: a finished stamp already on the account (the 403 above
    // covers it) or a clock that cannot be trusted falls back to the single open card every other reader sees.
    const tourLive = isDemoTourLive(
      demoTourStateFromMetadata({ ...(reader.metadata || {}), [DEMO_TOUR_STARTED_KEY]: startedAt }),
      scoreMode
    );
    const token = await timed(timings, "mint", () => mintDemoSession({
      ids: picked.ids,
      category: "",
      secret,
      scoreMode,
      // Never more open cards than the session has rows: a short pool still shows its own cards open rather than
      // failing the mint on a window wider than itself.
      openCards: tourLive ? Math.min(DEMO_OPEN_CARD_COUNT, picked.ids.length) : 1,
    }));
    log.info("demo session: signed-in mint", {
      requested: Array.isArray(body?.ids) ? (body.ids as unknown[]).length : 0,
      ignoredClientIds: Array.isArray(body?.ids) && body.ids.length > 0,
      scanned: picked.scanned,
      qualified: picked.qualified,
      chosen: picked.ids.length,
    });
    return json({ token, ids: picked.ids });
  }

  // The ten the tour shows: the newest active rows of the category the caller named, or of the default category when it
  // named none. Ordering by posted_at is what makes a re-mint inside the fifteen-minute funnel choose the same rows the
  // tour showed, which is what the post-pricing return depends on.
  // Main, 16 Dec 2026: no guest request may touch the corpus. A guest's rows come from the pinned sample the daily job
  // writes, and when the sample is missing the answer is an honest empty state - never a fall back to the live query,
  // which would put the corpus behind a public URL the first time the job is late.
  const sample = await readDemoSample(cfEnv);
  // The guest's page: three open cards followed by a masked list that keeps going, so the pick is the page length
  // rather than a taste. It is still the pinned sample and never the corpus.
  const sampleRows = sample ? pickFromSample(sample, category ?? "", DEMO_GUEST_MAX_IDS) : [];
  if (sampleRows.length === 0) {
    return json({ error: "no_demo_jobs" }, 404);
  }
  const ids = sampleRows.map((row) => row.id);

  // A guest has no resume of their own, so their tour is the placeholder one, always.
  const token = await timed(timings, "mint", () => mintDemoSession({
    ids,
    category: category ?? "",
    secret,
    scoreMode: "dummy",
    guest: true,
    // The first three cards open with full detail and everything after them is masked. The rows all stay in the token,
    // so the masked tail renders in place instead of the feed coming back empty; `w` is the boundary the card reads.
    // A category whose sample holds fewer rows than the open-card count still mints: the boundary is capped at the
    // number of ids the session actually names, so a one-row category opens its one card instead of refusing.
    openCards: Math.min(DEMO_GUEST_OPEN_IDS, ids.length),
  }));
  // 20 Dec, live on buildId befaeff2ba88: the constant moved to five and the committed sample carried three rows per
  // category, so every guest still saw three open cards while the suite stayed green - the cap above is silent by
  // design, and that silence is what let the fix land without an outcome. A sample short of the open-card count is a
  // data fact worth a log line and a name: regenerate with scripts/generate-demo-sample.mjs.
  if (ids.length < DEMO_GUEST_OPEN_IDS) {
    log.warn("demo session: sample shorter than the open-card count", {
      category: category ?? "",
      rows: ids.length,
      openCards: DEMO_GUEST_OPEN_IDS,
    });
  }
  return json({ token, ids });
}

/**
 * The mint, bounded.
 *
 * Everything in `mintSession` is an await on a network this route does not control: the shared rate limit, the
 * reader's auth lookup, and the signed-in pool read. Any one of them can hang, and a hang is not a slow answer - the
 * caller gets nothing at all. That is the state a guest saw on 20 Dec 2026: no error, no demo, 25.5 seconds of
 * nothing. `withResponseDeadline` answers when the budget runs out instead of leaving the request unsettled.
 *
 * Expiry answers 503 with `retryable`, which the demo page already renders as its retry line rather than an empty
 * tour, and the losing branch is left to finish detached (the helper's contract), so a late write is never lost.
 */
export async function POST(request: Request) {
  const started = Date.now();
  const timings: MintTimings = { marks: [] };
  const response = await withResponseDeadline<Response>(
    () => mintSession(request, timings),
    DEMO_MINT_DEADLINE_MS,
    (elapsedMs) => {
      log.error("demo session: mint deadline exceeded", {
        budgetMs: DEMO_MINT_DEADLINE_MS,
        elapsedMs,
      });
      return json({ error: "demo_slow", retryable: true }, 503);
    }
  );
  // Written last, and on every answer including the deadline's, so a hung request still says how long it took: `total`
  // is the request's own duration, never a stage's.
  const headers = new Headers(response.headers);
  headers.set("server-timing", [...timings.marks, `total;dur=${Date.now() - started}`].join(", "));
  return new Response(response.body, { status: response.status, headers });
}
