/**
 * A reader who cannot be served the posting text must not pay for it (26 Dec 2026).
 *
 * `readStoredDescriptions` ran for every answer that had rows, and the recommended route's masked shape then set
 * `description: ""` for a reader who is neither Pro nor signed in (`route.ts`, the `maskedRowScore` branch), while
 * `maskedRowScore` itself is null for that reader - so no body the read returned could reach a card or a number.
 * Measured live on build 064a05734, guest, banded `yearsBands=0-1`, pageSize 50: 50 of 50 rows came back
 * `descriptionState: "complete"` with `description` length 0 on every one, and the read cost 452ms for 10 ids against
 * 897-913ms for 50. The bodies were read and thrown away.
 *
 * The change asks the database for the body's SIZE instead (`job_description_states`, migration 20261226a) and derives
 * the state from it. The cells below pin the three things that make that safe, in the order they can break:
 *
 *   1. a stored body of 400+ characters still reports `complete` for that reader;
 *   2. a row with no stored body still reports `empty`, and a read that fails still reports `unavailable` - the value
 *      measured live, where 2 of 10 guest pages returned `unavailable` on every row;
 *   3. the payload is unchanged for that reader, and a reader who CAN use the text (signed-in Free) still gets the full
 *      read. The third cell is the one that stops this from becoming a product change by accident, and the fourth stops
 *      it from being a paywall change.
 *
 * What could not be pinned from live evidence: `empty` was not observed in 500 live guest rows (the corpus carries a
 * body for nearly every posting), so its value here comes from `resolveDescriptionRead`'s own rule - the same rule the
 * old path applied - rather than from a reading. That is stated rather than hidden because it is the one value in this
 * file a live check cannot confirm today.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const BODY = "x".repeat(420);
const SHORT_BODY = "Short posting body.";

type Store = Record<string, string | null>;

/** Which description table each read touched, in order: the assertion that the body was never fetched. */
const reads = { jobDescriptions: 0, states: 0, failStates: false };

function jobRows() {
  const now = Date.now();
  return ["job-1", "job-2", "job-3"].map((id, i) => ({
    id,
    title: `Engineer ${i + 1}`,
    company: `Company ${i + 1}`,
    company_id: `c-${i + 1}`,
    category: "engineering",
    remote: false,
    job_type: "full-time",
    location: "Bengaluru, India",
    country_code: "IN",
    country: "IN",
    status: "active",
    is_active: true,
    posted_at: new Date(now - i * 60_000).toISOString(),
    created_at: new Date(now - i * 60_000).toISOString(),
    skills: [],
    description: null,
    experience: null,
  }));
}

/**
 * Answers `job_descriptions` (the full text) and `job_description_states` (the size alone) from the same store, so the
 * two paths are fed identical data and any difference in the payload is the change's own.
 */
function fakeClient(store: Store) {
  const builderFor = (table: string): any => {
    const builder: any = {};
    const read = () => {
      if (table === "job_descriptions") {
        reads.jobDescriptions += 1;
        return Promise.resolve({
          data: Object.entries(store)
            .filter(([, text]) => typeof text === "string")
            .map(([job_id, text]) => ({ job_id, description_text: text })),
          error: null,
        });
      }
      if (table === "job_description_states") {
        reads.states += 1;
        if (reads.failStates) return Promise.resolve({ data: null, error: { message: "states read failed" } });
        return Promise.resolve({
          data: Object.entries(store)
            .filter(([, text]) => typeof text === "string")
            .map(([job_id, text]) => ({ job_id, text_chars: String(text).trim().length })),
          error: null,
        });
      }
      return Promise.resolve({ data: jobRows(), count: 3, error: null });
    };
    for (const method of ["select", "eq", "in", "or", "order", "range", "limit", "is", "not", "gte", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) {
      builder[method] = () => builder;
    }
    builder.maybeSingle = read;
    builder.single = read;
    builder.then = (onF: any, onR: any) => read().then(onF, onR);
    builder.catch = () => builder;
    return builder;
  };
  return {
    from: (table: string) => builderFor(table),
    rpc: () => builderFor("jobs"),
    auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-free-1", email: "free@example.com" } }, error: null }) },
  };
}

/** No active subscription, so a signed-in reader is Free: `isPro` false, `isSignedIn` true. */
const TABLES_EXTRA: Record<string, any[]> = {
  subscriptions: [],
  user_preferences: [
    {
      user_id: "u-free-1",
      roles: ["Engineer"],
      experience_level: "senior",
      remote_preference: "any",
      locations: [],
      employment_types: ["full-time"],
      categories: ["engineering"],
      onboarding_completed: true,
    },
  ],
};

describe("a reader who cannot see the body does not read it", () => {
  async function run(store: Store, opts: { signedIn?: boolean } = {}) {
    reads.jobDescriptions = 0;
    reads.states = 0;
    const client: any = fakeClient(store);
    const base = client.from;
    client.from = (table: string) => {
      if (TABLES_EXTRA[table]) {
        const b: any = {};
        const read = () => Promise.resolve({ data: TABLES_EXTRA[table], count: TABLES_EXTRA[table].length, error: null });
        for (const m of ["select", "eq", "in", "or", "order", "range", "limit", "is", "not", "gte", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) b[m] = () => b;
        b.maybeSingle = read;
        b.single = read;
        b.then = (onF: any, onR: any) => read().then(onF, onR);
        b.catch = () => b;
        return b;
      }
      return base(table);
    };
    (globalThis as any).__mockSupabaseClient = client;
    const { GET } = await import("@/app/api/jobs/recommended/route");
    const headers: Record<string, string> = {};
    if (opts.signedIn) headers.Authorization = "Bearer free-token";
    const res = await GET(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", { headers }));
    const body = await res.json();
    return { body, jobs: body.jobs || [], status: res.status };
  }

  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
    process.env.COMPANY_GROUP_ID_SECRET = "test-hmac-secret-012345678901234567890";
    process.env.TIER_CONTINUATION_ENABLED = "false";
    reads.failStates = false;
  });

  afterEach(() => {
    delete (globalThis as any).__mockSupabaseClient;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.COMPANY_GROUP_ID_SECRET;
    delete process.env.TIER_CONTINUATION_ENABLED;
  });

  it("a stored body of 400+ characters still reports complete, and the body itself is never read", async () => {
    const { jobs } = await run({ "job-1": BODY, "job-2": BODY, "job-3": BODY });
    expect(jobs.length, "the page must serve rows, or this cell proves nothing").toBeGreaterThan(0);
    for (const card of jobs) {
      expect(card.descriptionState, `${card.id}`).toBe("complete");
      expect(card.description, `${card.id}`).toBe("");
    }
    expect(reads.jobDescriptions, "the full body read must not run for a guest").toBe(0);
    expect(reads.states, "the size read must be the one that ran").toBeGreaterThan(0);
  });

  it("a row with no stored body reports empty", async () => {
    const { jobs } = await run({});
    expect(jobs.length).toBeGreaterThan(0);
    for (const card of jobs) expect(card.descriptionState, `${card.id}`).toBe("empty");
  });

  it("a stored body under the snippet floor reports snippet", async () => {
    const { jobs } = await run({ "job-1": SHORT_BODY, "job-2": SHORT_BODY, "job-3": SHORT_BODY });
    for (const card of jobs) expect(card.descriptionState, `${card.id}`).toBe("snippet");
  });

  it("a size read that fails reports unavailable, which is what a live guest page shows when the read misses", async () => {
    reads.failStates = true;
    const { jobs } = await run({ "job-1": BODY, "job-2": BODY, "job-3": BODY });
    expect(jobs.length).toBeGreaterThan(0);
    for (const card of jobs) expect(card.descriptionState, `${card.id}`).toBe("unavailable");
  });

  it("every row's state is the one the old resolver computes from the full text", async () => {
    // The oracle is the resolver this change replaced at the call site: `resolveDescriptionRead` over the same store.
    // If the size-only path and the text path ever disagree about a row, this cell names the row and both values.
    const store = { "job-1": BODY, "job-2": SHORT_BODY };
    const { jobs } = await run(store);
    const { resolveDescriptionRead } = await import("@/lib/jobs/descriptionRead");
    const rows = jobRows();
    const expected = rows.map((row) => {
      const text = store[row.id as keyof typeof store];
      return [row.id, resolveDescriptionRead(row.description, text ? { state: "stored" as const, text } : { state: "none" as const, text: "" }).state];
    });
    const actual = jobs.map((j: any) => [j.id, j.descriptionState]);
    expect(actual).toEqual(expected);
    // And the payload carries no body at all: the change removes a read, it does not move a paid field.
    for (const card of jobs) expect(card.description).toBe("");
  });

  it("the reader who can use the body keeps the full read: the guard names both halves", async () => {
    // A signed-in Free reader cannot be driven through this harness - the entitlement read answers 503 without the
    // billing flags route.test.ts sets up - so the guard is asserted where it lives rather than left unproven. Both
    // halves matter: `isPro` alone would take the body from a Free reader whose score is made from it, and `isSignedIn`
    // alone would leave the wasted read running for every Pro reader.
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/app/api/jobs/recommended/route.ts", "utf8");
    expect(src).toContain("const bodyUnused = !isPro && !isSignedIn;");
    expect(src).toContain("readStoredDescriptionPresence(supabaseAdmin");
    expect(src, "the full read must still be reachable for a reader who can use it").toContain("readStoredDescriptions(supabaseAdmin");
  });
});
