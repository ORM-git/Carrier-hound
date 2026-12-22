/**
 * The deadline fallback's numbers carry the tag that lets a card print them.
 *
 * Live, 20 Dec, from the verify lane: a `deadline-fallback` answer carried a non-null `matchScore` on all 25 rows and
 * the page drew 25 cards reading "NOT SCORED YET". The gate that withheld them is right - a Free reader's card prints a
 * server number only when the row's revision carries the ".f." audience segment (`displayScore.ts`, `jobMatchScore`),
 * because a score built from paid inputs must not reach a Free reader. The fallback was incomplete: it built the number
 * and never stamped the tag the gate reads, so every row it served was a number the page then refused to draw.
 *
 * These cases pin both halves: the fallback stamps the lane it actually scored in, and the gate still withholds a
 * Pro-input score from a Free reader.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

function jobRows(n = 6) {
  return Array.from({ length: n }, (_, i) => ({
    id: `job-${i + 1}`,
    title: `Engineer ${i + 1}`,
    company: `Company ${i + 1}`,
    company_id: `co_${i + 1}`,
    category: "engineering",
    remote: false,
    remote_scope: "onsite",
    job_type: "full-time",
    location: `City ${i + 1}, India`,
    country_code: "IN",
    country: "IN",
    salary_min: 100000 + i,
    salary_max: 120000 + i,
    currency: "INR",
    salary_period: "year",
    salary_text: "100k - 120k",
    source_type: "direct",
    source: "direct",
    status: "active",
    is_active: true,
    posted_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    skills: ["React", "TypeScript"],
    description: "Build things with React and TypeScript.",
  }));
}

function fakeClient(rows: any[]) {
  const builder: any = {};
  const read = () => Promise.resolve({ data: rows, count: rows.length, error: null });
  for (const method of ["select", "eq", "in", "or", "order", "range", "limit", "is", "not", "gte", "lte", "ilike", "filter", "match", "returns", "abortSignal"]) {
    builder[method] = () => builder;
  }
  builder.maybeSingle = read;
  builder.single = read;
  builder.then = (onF: any, onR: any) => read().then(onF, onR);
  builder.catch = () => builder;
  return { from: () => builder, rpc: () => builder, auth: { getUser: () => Promise.resolve({ data: { user: { id: "u-1" } }, error: null }) } };
}

const ANSWERS = {
  roles: ["Engineer"],
  experienceLevel: "senior",
  resumeProfile: {
    skills: ["JavaScript", "TypeScript", "React"],
    yearsOfExperience: 1.5,
    preferredRoles: ["Engineer"],
    jobTitles: ["Engineer"],
    seniority: null,
  },
};

async function fallback(resolved: any, rows = jobRows(), query = "") {
  (globalThis as any).__mockSupabaseClient = fakeClient(rows);
  const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
  const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
  const req = new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25" + query, {
    headers: { Authorization: "Bearer test-token" },
  });
  const res = await cheapDegradedResponse(req, recommendationTiming(null), 900, 800, undefined, resolved, { server: [], stage: [], on: false }, Date.now() + 3000);
  return { res, body: await res.json() };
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

describe("the fallback's page order follows the numbers it prints (row 1, 21 Dec)", () => {
  it("orders the served window by the score, so a better match is never below a weaker one", async () => {
    // Measured live on build 89b0218ad7aa as a Free reader: the first page read 80, 73, 66, 49, 49, 80, 80, 80...
    // This path kept the cheap read's posted_at order and only decorated it with scores, so a card's number was never
    // used to place that card. The disclosure explains a weaker ranking; it does not make the page honest.
    const now = Date.now();
    const base = jobRows(1)[0];
    const rows = [
      { ...base, id: "weak-newest", title: "Welder", skills: ["Welding", "Forklift"], description: "Weld metal.", posted_at: new Date(now - 60_000).toISOString() },
      // Three skills, not two (21 Dec): SKILLS_EVIDENCE_MIN is 3, so a two-skill posting is not evidence of fit and this
      // row's whole advantage - a skills list the reader shared - stopped counting. Both rows then read the same number
      // and the page fell back to recency, so "strong-oldest" served second. That was the threshold working, not the
      // order breaking: the cell needs a row that is genuinely the better match under the rule it is testing.
      { ...base, id: "strong-oldest", title: "Engineer", skills: ["JavaScript", "TypeScript", "React"], description: "Build things with JavaScript, TypeScript and React.", posted_at: new Date(now - 5 * 24 * 3600_000).toISOString() },
    ];
    const { body } = await fallback({ isPro: false, userId: "u-1", answers: ANSWERS }, rows);
    const scores = body.jobs.map((j: any) => j.matchScore);
    // Both rows must be scored, or the order proves nothing about numbers.
    expect(scores.every((v: any) => typeof v === "number")).toBe(true);
    expect(body.jobs[0].id).toBe("strong-oldest");
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i], `row ${i} prints a higher number than the row above it`).toBeLessThanOrEqual(scores[i - 1]);
    }
  });
});

describe("a fallback page carries numbers a Free reader's card may print", () => {
  it("stamps the Free lane on every scored row, so the card's gate lets the number through", async () => {
    const { cardMatchScore } = await import("@/lib/matcher/displayScore");
    const { displayMatchScore } = await import("@/lib/matcher/scoring");
    const { res, body } = await fallback({ isPro: false, userId: "u-1", answers: ANSWERS });
    // The response names where its answers came from, so the next diagnosis is a read rather than an inference: the
    // handler had already resolved them for this request.
    expect(res.headers.get("x-cm-answers-source")).toBe("resolved");
    const scored = body.jobs.filter((j: any) => typeof j.matchScore === "number");
    expect(scored.length, "the fallback scored nothing, so this case would prove nothing").toBeGreaterThan(0);

    for (const row of scored) {
      expect(typeof row.scoreRevision).toBe("string");
      expect(row.scoreRevision).toContain(".f.");
      // The bug, stated as the reader sees it: the same gate the card calls, over the same row.
      // The card prints the display value of the row's score, so that is what the gate must return - a number, not null.
      expect(cardMatchScore(row, null, false, true), `row ${row.id} carries a number the card withholds`).toBe(displayMatchScore(row, null));
    }
  });

  it("stamps the Pro lane when it scored in the Pro shape, and the gate still withholds it from a Free reader", async () => {
    // The gate is the point of this case: it must keep withholding a Pro-input score from a Free reader. If someone
    // loosens `jobMatchScore`, this reds - which is the failure mode that would make the fix above unsafe.
    const { cardMatchScore } = await import("@/lib/matcher/displayScore");
    const { displayMatchScore } = await import("@/lib/matcher/scoring");
    const { body } = await fallback({ isPro: true, userId: "u-1", answers: ANSWERS });
    const scored = body.jobs.filter((j: any) => typeof j.matchScore === "number");
    expect(scored.length).toBeGreaterThan(0);

    for (const row of scored) {
      expect(row.scoreRevision).toContain(".p.");
      expect(cardMatchScore(row, null, false, true)).toBeNull();
      // The same row prints for a Pro reader: the number is real, the audience is what differs.
      expect(cardMatchScore(row, null, true, true)).toBe(displayMatchScore(row, null));
    }
  });

  it("names the source of its answers, so an unscored page can say which of the three missed", async () => {
    // Four state words and nothing else: where the answers came from, or that there were none. Before this the only
    // witness was a worker-tail log line, and a cold cache, a reader with no resume and a reader with no answers all
    // looked the same in the payload.
    const resolvedRead = await fallback({ isPro: false, userId: "u-1", answers: ANSWERS });
    expect(resolvedRead.res.headers.get("x-cm-answers-source")).toBe("resolved");

    // A request whose pre-pool group never finished, with no user to read answers for: nothing to read, nothing cached.
    const nothing = await fallback({ isPro: false });
    expect(nothing.res.headers.get("x-cm-answers-source")).toBe("none");
    expect(nothing.body.jobs.every((j: any) => j.matchScore === null)).toBe(true);
  });

  it("says whether the row was scored, so the placeholder and the number agree", async () => {
    const { scoreIsComputed } = await import("@/lib/jobs/scoreBasis");
    const { body } = await fallback({ isPro: false, userId: "u-1", answers: ANSWERS });
    for (const row of body.jobs) {
      if (typeof row.matchScore === "number") {
        expect(scoreIsComputed(row.matchScore, row.scoreBasis)).toBe(true);
        expect(row.scoreBasis === "computed" || row.scoreBasis === "computed-zero").toBe(true);
      } else {
        expect(row.scoreBasis).toBe("not-computed");
      }
    }
  });
});

describe("a location filter refuses the view rather than returning nothing (21 Dec)", () => {
  // jobs_public.location is a CASE over the viewer's plan - empty on every row an unpaid viewer reads, 0 of 754,399
  // rows filled. Without the service key this path reads the view, so a location filter there can only match nothing
  // and the reader would get an empty page that reads as "no jobs in San Francisco" rather than as a refusal.
  it("answers 503 naming the reason when a location term meets the view", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const { res, body } = await fallback({ isPro: false, userId: "u-1", answers: ANSWERS }, jobRows(), "&location=San%20Francisco");
    expect(res.status).toBe(503);
    expect(body.degraded).toBe("location-filter-unavailable");
    expect(body.jobs).toEqual([]);
  });

  it("and answers normally when no location was asked for, so the refusal is the filter and not the missing key", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const { res } = await fallback({ isPro: false, userId: "u-1", answers: ANSWERS }, jobRows());
    expect(res.status).not.toBe(503);
  });
});

/* 21 Dec 2026, build 26b23e6aae98: a Pro deadline page printed 81, 73, 73, ... then SEVEN identical 35s - eight
   distinct values out of 25 - while the pool-timeout page for the same account and filters ran 93 down to 73. A block at
   exactly 35 is the skills part full with every other part unstated, which is what newest-rows-corpus-wide looks like
   when the reader's job type and level were never applied to the query. Both are applied now; these cells pin the two
   things a caller can see without a predicate-aware fake - the request carries the clauses, and the relaxed header stops
   claiming a filter gave way when it did not. */
describe("the deadline read applies the reader's job type and level", () => {
  it("stops naming job_type as relaxed once the clause is applied", async () => {
    const { res } = await fallback({ isPro: false, userId: "u-1", answers: ANSWERS }, jobRows(), "&jobType=full-time");
    expect(res.headers.get("x-cm-relaxed") || "").not.toContain("job_type");
  });

  it("still names job_type when there is nothing to apply it to", async () => {
    // A caller with no job type gets no clause, so nothing was relaxed and nothing is claimed - the header must not
    // start naming a filter that was never asked for.
    const { res } = await fallback({ isPro: false, userId: "u-1", answers: ANSWERS }, jobRows(), "");
    expect(res.headers.get("x-cm-relaxed") || "").not.toContain("job_type");
  });

  it("stops naming seniority as relaxed once the level clause is applied", async () => {
    const { res } = await fallback({ isPro: false, userId: "u-1", answers: ANSWERS }, jobRows(), "&level=senior");
    expect(res.headers.get("x-cm-relaxed") || "").not.toContain("seniority");
  });
});

// 22 Dec: the degraded path decided identity from the Authorization header alone, so a browser request - which carries
// the session cookie and no header - was answered as a guest on this path while the same session answered free or pro
// on the ordinary one. Measured live on 9bae39be3: `x-cm-viewer: guest`, personalized false, every card masked, then two
// free/personalized answers seconds later on the same session. The routes had been fixed for this (readSessionCookieToken);
// this module had not, and its own comment says the opposite of what it did - "for a signed-in reader this answer must
// know the plan before it serves rows".
describe("the degraded path reads the session cookie, not only the bearer (22 Dec)", () => {
  const cookieFor = (token: string) =>
    "sb-testproject-auth-token=" + encodeURIComponent(JSON.stringify({ access_token: token }));

  // A client that records which token the identity read was given, so the cell asserts the mechanism and not just the
  // header word: a viewer word that happens to be right while the token was never read would be the same bug wearing a
  // better label.
  function recordingClient(seen: string[]) {
    const base = fakeClient(jobRows());
    return {
      ...base,
      auth: {
        getUser: async (token: string) => {
          seen.push(token);
          return { data: { user: { id: "u-1" } }, error: null };
        },
      },
    };
  }

  async function answerWith(headers: Record<string, string>, resolved?: { isPro: boolean | null; userId?: string | null; answers?: any }) {
    const seen: string[] = [];
    (globalThis as any).__mockSupabaseClient = recordingClient(seen);
    const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
    const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
    const req = new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", { headers });
    // isPro null is the real degraded state: the handler died before it resolved the plan, which is exactly when this
    // path has to resolve it itself.
    const res = await cheapDegradedResponse(
      req, recommendationTiming(null), 900, 800, undefined,
      resolved ?? { isPro: null, userId: null }, { server: [], stage: [], on: false }, Date.now() + 3000,
    );
    return { res, seen };
  }

  it("a cookie-only signed-in request is never answered as a guest, and its token is the one read", async () => {
    const { res, seen } = await answerWith({ cookie: cookieFor("tok-cookie") });
    expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
    // Not guest. It may be pro, free or unknown - unknown is the honest state when the plan read does not answer, and
    // the module documents that a signed-in reader must never be given a Free verdict this path cannot support.
    expect(res.headers.get("x-cm-viewer")).not.toBe("guest");
    expect(seen).toContain("tok-cookie");
  });

  it("a Pro reader's degraded page says personalized, and does not disagree with its own rows (22 Dec)", async () => {
    // Live on 65c83637, San Francisco, x-cm-degraded: deadline-fallback: a Pro page came back as `personalized: false` beside
    // `isPro: true`, 0 masked rows and 25 of 25 scored. The field was a hardcoded false, so the answer contradicted itself and a
    // client that keys on it would render the guest experience for a reader whose rows say otherwise - the identity defect one
    // field further in. The rows here are scored from the reader's own answers, so the body has to say so.
    const { res } = await answerWith({ cookie: cookieFor("tok-cookie") }, { isPro: true, userId: "u-1", answers: { roles: ["Engineer"], experienceLevel: "senior" } });
    const body = await res.json();
    expect(res.headers.get("x-cm-degraded")).toBe("deadline-fallback");
    expect(body.isPro).toBe(true);
    expect(body.personalized).toBe(true);
    // The other side of the same field, so the assertion is about the evidence and not about a constant that flipped from
    // false to true: the same path with no answers to score from must still say personalized false. This harness's fixture rows
    // carry no scoring inputs, so "the rows were scored" cannot be asserted here - the two-sided field check is what keeps the
    // field tied to the answers rather than to a hardcoded value in either direction.
    const withoutAnswers = await answerWith({ cookie: cookieFor("tok-cookie") }, { isPro: true, userId: "u-1" });
    const withoutBody = await withoutAnswers.res.json();
    expect(withoutBody.personalized).toBe(false);
  }, 25000);

  it("a genuinely anonymous request still answers guest, and reads no token at all", async () => {
    // The direction a careless fix breaks: a cookie fallback that treats "no header" as "signed in" would hand a guest
    // a signed-in answer, which is worse than the bug above.
    const { res, seen } = await answerWith({});
    expect(res.headers.get("x-cm-viewer")).toBe("guest");
    expect(seen).toEqual([]);
  });
});
