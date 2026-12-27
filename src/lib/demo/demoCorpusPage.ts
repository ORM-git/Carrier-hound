/**
 * The guest demo's corpus pages: what a visitor sees after the pinned sample's first page runs out.
 *
 * Owner, 19 Dec: "List khatam nhi honi chyiye", said twice. The demo's list must not end, and he was told what that
 * means - the demo reading the real corpus with every identity field stripped - so this is an authorised read of the
 * corpus by an unauthenticated caller, and the strip below is the whole reason it is allowed to exist.
 *
 * What is reused rather than re-spelled, because a second spelling of any of these is how the two paths drift:
 * - `applyBaseVisibility` (src/lib/jobs/searchFilters.ts): the same "this row is a live, visible posting" predicate the
 *   signed-in feed applies.
 * - `categoryFilterSpec` / `categoryFilterOrClause` / `resolveCategoryParam`: the same category predicate the catalog
 *   counts and the feed filters with.
 * - `negateClause`: the same complement the feed's relaxation ladder uses, so a rung's rows are the rows the earlier
 *   rung did not serve.
 * - `withLockedFields`: the same mask every other surface applies to a non-paid reader.
 * - `signFeedTailCursor` / `readFeedTailCursor`: the same signed cursor, so a page position cannot be edited.
 * - `experienceFact`: the same experience label, derived server-side from the full text before the text is dropped.
 *
 * What is NOT reused, and why: the feed's masked path is `getHandler` in src/app/api/jobs/recommended/route.ts - one
 * 3,200-line function that resolves the reader's entitlement, races a response deadline, reads and writes three
 * caches, and answers per-reader ("Cache-Control: private, no-store"). None of that is a call a public demo can make:
 * there is no exported function to call, the auth it reads is a signed-in reader's, and its response shape carries the
 * reader's own scores. Reusing the handler would mean either calling it unauthenticated (it answers
 * with a sign-in state) or refactoring the paid feed to extract it, which is a change to the surface this patch is
 * least allowed to touch. So the rules are imported and the I/O is this module's own.
 *
 * Nothing here reads the database. It takes rows and returns cards, or returns a clause for the route to apply.
 */

import { categoryFilterOrClause, categoryFilterSpec } from "@/lib/jobs/categoryTitleFallback";
import { resolveCategoryParam } from "@/lib/jobs/categoryParam";
import { negateClause } from "@/lib/jobs/clauseNegation";
import { experienceFact } from "@/lib/jobs/jobFacts";
import { cleanJobTitle } from "@/lib/jobs/jobTitle";
import { sanitizeSearchQuery } from "@/lib/jobs/searchFilters";
import { withLockedFields } from "@/lib/jobs/lockedFields";
import { DEMO_DUMMY_SCORES, demoDummyScore } from "@/lib/demo/demoScore";

/** One page of masked corpus rows. The sample's own page is the same size, so a walk changes page length nowhere. */
export const DEMO_CORPUS_PAGE_SIZE = 30;

/**
 * How many corpus pages one session may read.
 *
 * A hundred pages is 3,000 rows, which no reader reaches in the token's fifteen minutes; the per-visitor rate limit
 * below is the bound that actually bites (200 pages per five minutes). Ten pages was the first number here and it was
 * wrong in the same way the three-row sample was: a wall at 300 rows is still a list that ends, which is the thing
 * this cut exists to remove. It stays a cap rather than nothing so one runaway client cannot page forever on one
 * session, and it stays per session so a new session starts its own count.
 */
export const DEMO_CORPUS_MAX_PAGES = 100;

/**
 * The per-visitor limit on corpus pages, and why these numbers.
 *
 * This is now the only public path to the corpus, so it carries its own limit rather than borrowing the demo mint's:
 * 200 pages per 5 minutes per IP is 6,000 masked rows. It was 40, and 40 was wrong in two ways the live walk showed
 * (main, 19 Dec): 40 pages is about four presses at 30 rows a page, and a fresh load then 429s on the page's own
 * automatic follow-up because the IP budget was already spent; and an office or campus shares one IP, so a handful of
 * visitors could turn the demo off for everyone behind it. The cost argument that made 40 sensible was the loose
 * category/title rung, and that rung is gone - every corpus page is now an indexable read. The bound on one walk is the
 * per-session page cap, not this. The rows a scraper would collect carry no company, no logo, no salary, no location,
 * no description, no apply URL and no usable id (see toMaskedCorpusCard), which is what makes a generous page count
 * safe: what it gets is a list of job titles.
 *
 * The counter is shared (Supabase) when the RPC is available and in-process otherwise - the same honesty the demo's
 * existing used-session budget records: without the shared store this is a courtesy throttle per instance, not a guard.
 */
export const DEMO_CORPUS_RATE_LIMIT = { maxRequests: 200, windowSeconds: 300 };

/**
 * The columns a corpus page reads. `description` is here and never in the payload: the experience label is derived from
 * the full text server-side (experienceFact), which is the same order the feed does it in - derive, then drop the text.
 * `id` is here for the cursor anchor and for the opaque id below; it is never sent.
 */
export const DEMO_CORPUS_COLUMNS = [
  "id",
  "title",
  "category",
  "remote",
  "is_remote",
  "remote_scope",
  "remote_eligibility",
  "experience_years_min",
  "experience_years_max",
  "description",
  "posted_at",
].join(", ");

/**
 * The relaxation ladder, in order. Each rung is a partition of the rows the rungs before it did not serve:
 *
 *   strict   rows the reader's chosen category selects (the same predicate the catalog counts);
 *   any      every other visible row.
 *
 * Every active row falls into exactly one rung, so a walk neither repeats a row nor ends while the corpus has one.
 * With no category in the token there is one rung and it is `any`.
 *
 * There was a third rung between them - a loose category/title match - and it is gone on purpose: its clause is
 * `category.ilike.%c%,title.ilike.%c%`, a leading wildcard no btree serves, measured at 8,681 ms on the degraded
 * fallback. On an unauthenticated endpoint whose only caps are per-isolate courtesy throttles, that arm must not be
 * reachable at all. Dropping it does not narrow what a guest can see, because `any` is defined as the complement of
 * `strict`: strict plus any is still the whole visible corpus.
 */
export type DemoCorpusRung = "strict" | "any";

export function demoCorpusRungs(category: string | null | undefined): DemoCorpusRung[] {
  return category && category.trim() ? ["strict", "any"] : ["any"];
}

export function nextDemoCorpusRung(rung: DemoCorpusRung, category: string | null | undefined): DemoCorpusRung | null {
  const rungs = demoCorpusRungs(category);
  const at = rungs.indexOf(rung);
  if (at < 0) return rungs[0] ?? null;
  return rungs[at + 1] ?? null;
}

/** The strict rung's own clause: the catalog's predicate, in the form `.or()` takes so the same string can be negated. */
export function demoStrictCategoryClause(category: string): string | null {
  const clean = sanitizeSearchQuery(category);
  if (!clean) return null;
  const key = resolveCategoryParam(clean).key;
  const spec = categoryFilterSpec(key);
  if (!spec) return null;
  if (spec.terms.length) return categoryFilterOrClause(spec);
  if (!spec.categories.length) return null;
  return `category.in.(${spec.categories.join(",")})`;
}

/**
 * What one rung's read adds, as clauses the route applies with `.or()`.
 *
 * `positive` is the rung's own filter; `exclusions` are the complements of the rungs before it, so the three reads
 * partition the corpus instead of overlapping it. A clause this code cannot complement is reported as `unprovable`
 * rather than skipped silently: the route then treats the rung as dry, because serving it un-excluded would repeat
 * rows the reader has already seen.
 */
export interface DemoCorpusRungClauses {
  positive: string | null;
  exclusions: string[];
  unprovable: boolean;
}

export function demoCorpusRungClauses(rung: DemoCorpusRung, category: string | null | undefined): DemoCorpusRungClauses {
  const strict = demoStrictCategoryClause(category || "");
  if (rung === "strict") return { positive: strict, exclusions: [], unprovable: false };
  // "any": every visible row the STRICT rung did not serve - the complement of the category predicate, never of the
  // loose match that used to sit between the two. Excluding the wrong one is invisible from the outside: the walk still
  // never ends, and the rows only the loose match would have served simply never appear.
  if (!strict) return { positive: null, exclusions: [], unprovable: false };
  const complement = negateClause(strict);
  return { positive: null, exclusions: complement ? [complement] : [], unprovable: !complement };
}

/** The keyset clause for a page that continues below an anchor, in the list's own order (posted_at DESC, id DESC). */
export function demoCorpusAnchorClause(anchor: { at: string | null; id: string } | null): string | null {
  if (!anchor) return null;
  return anchor.at
    ? `posted_at.lt."${anchor.at}",and(posted_at.eq."${anchor.at}",id.lt.${anchor.id})`
    : `and(posted_at.is.null,id.lt.${anchor.id})`;
}

/**
 * The number a corpus card prints: the same dummy ladder, cycled.
 *
 * The ladder is thirty values, so a walk past the first page would print one number for every row after the thirtieth
 * - the "one number repeated" defect the ladder was lengthened to remove, only later in the walk. Cycling keeps every
 * page reading as a ranking. It is a placeholder either way: no guest has a resume, so no number here was computed
 * from anything of theirs.
 */
export function demoCorpusScore(indexInPage: number): number {
  const i = Number.isFinite(indexInPage) && indexInPage >= 0 ? Math.floor(indexInPage) : 0;
  return demoDummyScore(i % DEMO_DUMMY_SCORES.length);
}

/**
 * The id a corpus card carries: an HMAC of the row's real id, truncated. Never the real id.
 *
 * The rule it implements: nothing in a demo response may let a caller fetch the unmasked row. A real id is exactly
 * that - the demo's own signed-in single-row read takes one, and so does every other surface. The opaque id is stable
 * for a row (so a client can key on it and a re-read returns the same card) and carries no way back to the row it
 * stands for. It is not in any session's ids, so asking this route for one answers not_in_session.
 */
export async function demoCorpusJobId(secret: string, jobId: string): Promise<string> {
  const encoder = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`cm-demo-corpus-id-v1:${secret}`));
  const key = await crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(String(jobId)));
  const bytes = new Uint8Array(signature).slice(0, 12);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  const body = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `demo-${body}`;
}

/**
 * One corpus row, as the guest sees it.
 *
 * The allowed list is the owner's, and it is exhaustive: title, category, work model, level, experience and the dummy
 * score. Everything else is stripped here, on the server, so it is not in the response for a curious reader to find -
 * and the fields that are stripped are the ones that make a row an employer rather than a job: company name, company
 * id, logo and domain, salary, location, country, job type, posted date, keywords, description and the apply link.
 *
 * `level` is not a column: the card derives it from the title (inferJobLevel), which the guest sees anyway, so it is
 * the title and nothing else that carries it.
 *
 * The mask is `withLockedFields` - the same call every other surface makes - so a corpus card and the sample's fourth
 * card are masked by one implementation, not two that agree today.
 */
export function toMaskedCorpusCard(row: any, opts: { id: string; score: number }): Record<string, any> {
  const masked: any = withLockedFields(
    {
      id: opts.id,
      title: typeof row?.title === "string" ? cleanJobTitle(row.title) : "",
      company: "",
      company_id: null,
      companyId: null,
      location: "",
      salary: "",
      date: "",
      postedAt: undefined,
      firstSeenAt: null,
      remote: Boolean(row?.remote ?? row?.is_remote),
      is_remote: Boolean(row?.is_remote ?? row?.remote),
      remoteScope: typeof row?.remote_scope === "string" ? row.remote_scope : undefined,
      remoteEligibility: typeof row?.remote_eligibility === "string" ? row.remote_eligibility : undefined,
      country: "",
      type: "",
      category: typeof row?.category === "string" ? row.category : "",
      role_category: null,
      top_keywords: [],
      applyUrl: "",
      applyDestination: null,
      logo: null,
      logoUrl: null,
      companyLogoUrl: null,
      companyDomain: null,
      comp_masked: true,
      // The label, not the text it came from: the description stays on the server.
      experience: experienceFact(row) || null,
      score: opts.score,
    },
    true,
    false
  );
  // `withLockedFields` empties the pay through its own fields; the two the card also reads are nulled here so a masked
  // corpus row carries no salary spelling at all.
  masked.salary_display = null;
  masked.salary_original = null;
  return masked;
}

/**
 * Per-session page counter.
 *
 * Keyed by the session, so the cap bounds one walk rather than the demo. In-process, like the demo's used-session
 * budget: with no shared store the count is per instance, which is the same caveat that budget records rather than a
 * new one. Entries expire with the token that made them.
 */
const sessionPages = new Map<string, { pages: number; expiresAt: number }>();

/** How many pages this session has spent, without spending one. The route asks this before doing the work. */
export function demoCorpusPagesUsed(sessionKey: string, now: number = Date.now()): number {
  const entry = sessionPages.get(sessionKey);
  return entry && entry.expiresAt > now ? entry.pages : 0;
}

export function takeDemoCorpusPage(sessionKey: string, now: number = Date.now()): { allowed: boolean; pages: number } {
  const existing = sessionPages.get(sessionKey);
  const entry = existing && existing.expiresAt > now ? existing : { pages: 0, expiresAt: now + 15 * 60 * 1000 };
  if (entry.pages >= DEMO_CORPUS_MAX_PAGES) {
    sessionPages.set(sessionKey, entry);
    return { allowed: false, pages: entry.pages };
  }
  entry.pages += 1;
  sessionPages.set(sessionKey, entry);
  // A Map that only grows is a leak on an edge isolate; the sweep is cheap because the entries are few.
  if (sessionPages.size > 512) {
    for (const [key, value] of sessionPages) if (value.expiresAt <= now) sessionPages.delete(key);
  }
  return { allowed: true, pages: entry.pages };
}

/** Test hook: the counter is module state, and a test file mints many sessions. */
export function _resetDemoCorpusPages() {
  sessionPages.clear();
}
