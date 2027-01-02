/**
 * A fallback page must not serve a page of cards with no text.
 *
 * Row 334 (25 Dec 2026): the deadline path selected `description` from the table and then built every row with
 * `description: ""`, so a reader whose ranked read missed its deadline got a full page of cards with nothing on them -
 * the state reported as the feed looking broken. The text sits in `job_descriptions` for three rows in four, which is
 * exactly what the ranked feed and search already read; this path read neither.
 *
 * The cells below pin the halves that can regress separately: the fallback reads the stored text when the column is
 * empty, it still prefers the column when the column has something to say, and - the half the first cut of this change
 * got wrong (#3513 review, 25 Dec 2026) - only a Pro reader is served it at all. Description is a paid field: the
 * recommended route's masked shape sets "" for a Free reader, search sets "" for a non-Pro reader, and this path's
 * masked branch resolves it for nobody. A cell that only asserted "" for a Free reader would prove the leak closed
 * while the text had quietly stopped reaching the readers who pay for it, so the paywall cell asserts both readers on
 * the same fixture.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const DESCRIPTIONS: Record<string, string> = {
  "job-1": "Stored in job_descriptions, not in the column.",
};

// One instant per RUN, a minute apart per row. The rows used to stamp `new Date()` each, so whether two rows tied, and
// which of them came first, depended on whether a millisecond boundary fell between building them; a Free run and a
// Pro run built separately could then order the page differently, and the cell comparing their first rows failed on
// a loaded machine and passed alone.
//
// Captured once at module level rather than pinned to a calendar date: a fixed instant ages. This fixture drives a
// route that imports `datePostedCutoff`, so a pinned date would eventually fall outside a recency window and the rows
// would drop out of the page - the cell would then assert over a shorter list instead of failing loudly, which is a
// slower flake replacing a faster one. One constant read by both runs removes the boundary; Date.now() keeps the rows
// recent and recency live. The only thing given up is cross-run byte reproducibility, which this fixture never had.
const POSTED_BASE = Date.now();
function jobRows(columnText: string | null, titles?: string[]) {
  return Array.from({ length: 3 }, (_, i) => ({
    id: `job-${i + 1}`,
    title: titles?.[i] ?? `Engineer ${i + 1}`,
    company: `Company ${i + 1}`,
    category: "engineering",
    remote: false,
    job_type: "full-time",
    location: "City, India",
    country_code: "IN",
    country: "IN",
    status: "active",
    is_active: true,
    posted_at: new Date(POSTED_BASE - i * 60_000).toISOString(),
    created_at: new Date(POSTED_BASE - i * 60_000).toISOString(),
    skills: [],
    description: columnText,
  }));
}

/** Answers job_descriptions from DESCRIPTIONS and every other table from the rows handed in. */
function fakeClient(rows: any[]) {
  const builderFor = (table: string): any => {
    const builder: any = {};
    const read = () =>
      Promise.resolve({
        data: table === "job_descriptions"
          ? rows.filter((r) => DESCRIPTIONS[r.id]).map((r) => ({ job_id: r.id, description_text: DESCRIPTIONS[r.id] }))
          : rows,
        count: rows.length,
        error: null,
      });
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
    auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) },
  };
}

const ANSWERS = { roles: ["Engineer"], experienceLevel: "senior" };

describe("a fallback card carries the posting text", () => {
  async function run(columnText: string | null, opts: { isPro: boolean; titles?: string[] } = { isPro: true }) {
    const rows = jobRows(columnText, opts.titles);
    (globalThis as any).__mockSupabaseClient = fakeClient(rows);
    const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
    const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
    const req = new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", {
      headers: { Authorization: "Bearer test-token" },
    });
    // A minute, not a few seconds: the read deadline is a wall clock and every cell in this file turns on whether the
    // read came back in time. On a cold tree a three-second budget expires, the row drops to `unavailable`, and the
    // cell answers a different branch than the one it names - the intermittent failure this file had. Widened rather
    // than faked: the budget is compared against real time, so a frozen Date would hide the miss, not prevent it.
    const res = await cheapDegradedResponse(req, recommendationTiming(null), 900, 800, undefined, { isPro: opts.isPro, userId: "u-1", answers: ANSWERS }, { server: [], stage: [], on: false }, Date.now() + 60_000);
    const body = await res.json();
    // The response says which row shape it built: `isPro: true` only when this path resolved the reader as Pro AND had
    // the service key to build the paid shape. Every cell asserts it, so a cell that meant to test the pro shape can
    // never pass - or fail - because it quietly got the masked one instead.
    return { jobs: body.jobs || [], body };
  }

  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
    process.env.LOCK_LOCATION_SALARY_ENABLED = "true";
  });

  afterEach(() => {
    delete (globalThis as any).__mockSupabaseClient;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.LOCK_LOCATION_SALARY_ENABLED;
  });

  it("a Pro reader reads the stored text when the column is empty", async () => {
    const { jobs, body } = await run(null);
    expect(body.isPro, "this cell is about the pro row shape").toBe(true);
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.map((j: any) => [j.id, j.description]), "every card on the page").toContainEqual(["job-1", "Stored in job_descriptions, not in the column."]);
  });

  it("a fallback card prints the cleaned title, the same title the ranked feed prints", async () => {
    const { jobs, body } = await run(null, { isPro: true, titles: ["Head of Global Marketing_MPIN", "Engineer 2", "Engineer 3"] });
    expect(body.isPro, "this cell is about the pro row shape").toBe(true);
    expect(jobs.find((j: any) => j.id === "job-1")?.title, "the suffix belongs to the board, not the posting").toBe("Head of Global Marketing");
    expect(jobs.find((j: any) => j.id === "job-2")?.title, "a title with nothing to clean is printed as it is").toBe("Engineer 2");
  }, 30000);

  it("a Pro reader keeps the column's own text when the column has some", async () => {
    const { jobs, body } = await run("Written by a small board source.");
    expect(body.isPro, "this cell is about the pro row shape").toBe(true);
    expect(jobs.map((j: any) => [j.id, j.description]), "every card on the page").toContainEqual(["job-1", "Written by a small board source."]);
  });

  // The paywall, both halves on one fixture. Description is paid: a Free reader's card carries "" here exactly as it
  // does on the ranked feed (route.ts:4259) and on search. The Pro half is not decoration - without it this cell
  // passes on a build that withholds the text from everyone, which is the state row 334 was opened about.
  it("a Free reader's card carries no description, from the same fixture that gives a Pro reader the text", async () => {
    for (const columnText of [null, "Written by a small board source."]) {
      const free = await run(columnText, { isPro: false });
      const pro = await run(columnText, { isPro: true });
      // Both halves are the shape they claim to be. A "free" run that got the paid shape would pass the "" loop by
      // accident on one build and fail on the next, which is not a cell anyone can read.
      expect(free.body.isPro, `column=${columnText} (a free reader must not get the paid shape)`).not.toBe(true);
      expect(pro.body.isPro, `column=${columnText}`).toBe(true);
      expect(free.jobs.length).toBeGreaterThan(0);
      expect(pro.jobs.length).toBeGreaterThan(0);
      // By id, not by position: the three fixture rows can land in the same millisecond, and the score tie-break then
      // reads recency, so which row is served first is not something this cell gets to assume.
      const freeCard = free.jobs.find((j: any) => j.id === "job-1");
      const proCard = pro.jobs.find((j: any) => j.id === "job-1");
      // The row is otherwise a card: this is not a cell that passes because nothing was served.
      expect(freeCard && proCard, "job-1 must be on both pages").toBeTruthy();
      for (const card of free.jobs) expect(card.description, `column=${columnText}`).toBe("");
      expect(proCard!.description, `column=${columnText}`).toBe(
        columnText ?? "Stored in job_descriptions, not in the column.",
      );
    }
  });
});

// Score issue, 25 Dec 2026 (owner: "card aur detail pe same number"). This path scored the window to order it and only
// then read the stored text, so every number on a fallback page was the job scored on no text at all - a different
// number from the detail, which scores the body. The text is read first now, and the score is made from it.
describe("a fallback card's number is made from the posting text", () => {
  async function scoreOfJob1(withBody: boolean) {
    const { EMPTY_RESUME_PROFILE } = await import("@/lib/onboarding/resumeProfile");
    const saved = DESCRIPTIONS["job-1"];
    DESCRIPTIONS["job-1"] = "Run Kubernetes and Terraform, write Go and PostgreSQL, own the gRPC services and their CI.";
    if (!withBody) delete DESCRIPTIONS["job-1"];
    try {
      const rows = jobRows(null);
      (globalThis as any).__mockSupabaseClient = fakeClient(rows);
      const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
      const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
      const answers = {
        ...ANSWERS,
        resumeProfile: { ...EMPTY_RESUME_PROFILE, skills: ["Kubernetes", "Terraform", "Go", "PostgreSQL", "gRPC"], jobTitles: ["Platform Engineer"] },
      };
      const req = new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", { headers: { Authorization: "Bearer test-token" } });
      // The read's deadline is a wall clock, and this cell's whole subject is which branch the read came back on: a
      // budget that expires on a slow box drops the row to `unavailable`, the number falls back to the no-text score,
      // and the cell reds for a reason that has nothing to do with the fix. A minute rather than a few seconds, so the
      // only way this read can miss is a genuine bug. Widened rather than faking the clock: the budget is compared
      // against real time, so a frozen Date would not stop the miss - it would only hide it.
      const res = await cheapDegradedResponse(req, recommendationTiming(null), 900, 800, undefined, { isPro: true, userId: "u-1", answers }, { server: [], stage: [], on: false }, Date.now() + 60_000);
      const body = await res.json();
      return (body.jobs || []).find((j: any) => j.id === "job-1")?.matchScore ?? null;
    } finally {
      DESCRIPTIONS["job-1"] = saved;
    }
  }

  beforeEach(() => { process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key"; });
  afterEach(() => { delete (globalThis as any).__mockSupabaseClient; delete process.env.SUPABASE_SERVICE_ROLE_KEY; });

  it("a body that names the reader's skills raises the number over the same row with no body", async () => {
    const withBody = await scoreOfJob1(true);
    const withoutBody = await scoreOfJob1(false);
    expect(withBody).not.toBeNull();
    expect(withoutBody).not.toBeNull();
    expect(withBody!).toBeGreaterThan(withoutBody!);
  });
});
