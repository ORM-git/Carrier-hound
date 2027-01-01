/**
 * Score issue, 25 Dec 2026 (owner, live on a873cb44f, Free account, /jobs?category=engineering): DeepIntent
 * "Senior Software Engineer In Test" read 82 STRONG MATCH on the card and 42 FAIR MATCH in the detail seconds later;
 * Black Duck "Software Engineer SDET 3" read 75 and 61. The detail's parts added up to its own number, so the detail was
 * internally consistent and still wrong: it had been computed from different inputs.
 *
 * The exact shape of that bug: jobs.description is empty and the posting body lives in job_descriptions. These cells
 * drive the real handlers - the feed (the card), /api/jobs/search?id= (a Free reader's detail) and /api/jobs/pro?id=
 * (a Pro reader's detail) - over one such row and require one number.
 *
 * Cell 2 only counts once cell 1 holds: a detail whose parts sum to its number on the wrong inputs is what was live.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const db = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  sessionToken: null as string | null,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    let head = false;
    let write = false;
    const orders: Array<{ col: string; asc: boolean }> = [];
    const run = () => {
      if (write) return { data: [], error: null, count: 0 };
      let rows = (db.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      for (const o of [...orders].reverse()) {
        rows = [...rows].sort((a, b) => (a[o.col] === b[o.col] ? 0 : (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1)));
      }
      const count = rows.length;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (limit != null) rows = rows.slice(0, limit);
      return { data: head ? null : rows.map((r) => structuredClone(r)), error: null, count };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (res: any, rej: any) => Promise.resolve().then(run).then(res, rej);
        if (p === "maybeSingle" || p === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        if (p === "select") return (_c?: string, o?: { head?: boolean }) => { head = Boolean(o?.head); return b; };
        if (p === "insert" || p === "update" || p === "upsert" || p === "delete") return () => { write = true; return b; };
        if (p === "eq") return (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; };
        if (p === "neq") return (c: string, v: unknown) => { preds.push((r) => r[c] !== v); return b; };
        if (p === "in") return (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return b; };
        if (p === "or") return (e: string) => { preds.push((r) => matchesPostgrestOr(e, r)); return b; };
        // salary_min only (F3); other gte columns (posted_at windows) are not exercised here.
        if (p === "gte") return (c: string, v: any) => { preds.push((r) => r[c] != null && r[c] >= v); return b; };
        // Saved feed constraints (feedConstraints.ts): imatch = case-insensitive POSIX regex; not() negates.
        if (p === "filter") return (c: string, op: string, v: string) => { if (op === "imatch") preds.push((r) => new RegExp(v, "i").test(String(r[c] ?? ""))); return b; };
        if (p === "not") return (c: string, op: string, v: string) => { if (op === "imatch") preds.push((r) => !new RegExp(v, "i").test(String(r[c] ?? ""))); return b; };
        if (p === "order") return (col: string, o?: { ascending?: boolean }) => { orders.push({ col, asc: o?.ascending !== false }); return b; };
        if (p === "range") return (f: number, t: number) => { range = [f, t]; return b; };
        if (p === "limit") return (n: number) => { limit = n; return b; };
        return () => b;
      },
    });
    return b;
  }
  const client = {
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
    auth: {
      getUser: async (token?: string) => {
        const user = db.users[token || ""];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
      getSession: async () => ({ data: { session: db.sessionToken ? { access_token: db.sessionToken } : null }, error: null }),
    },
  };
  return { createClient: () => client, __client: client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));

const SECRET = "test-hmac-secret-012345678901234567890";
const ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
// The two rows that were wrong on the live site on 25 Dec (owner's screenshot: card 82 / detail 42 and card 75 / detail 61).
// Real ids, seeded here with the shape that caused it: the row's own description column is empty and the posting body
// lives in job_descriptions. They are the acceptance rows for the card/detail defect.
const LIVE_DEEPINTENT = "205305fd-85c9-4c42-9a3a-f0ffa1ff3b61";
const LIVE_BLACKDUCK = "19b7cc4d-3f81-4ab6-a22b-4469425cde99";
const BODY_BLACKDUCK =
  "Software Engineer - SDET 3. Build and own automated test suites in C# and .NET, drive Azure DevOps pipelines and " +
  "test REST services backed by PostgreSQL. Requirements: 8+ years of experience in software testing or development; " +
  "strong C# and .NET; experience with Selenium or Playwright.";
const NOW = Date.now();
const iso = (h: number) => new Date(NOW - h * 3600e3).toISOString();
// The stored body names the skills and the years. The row's own column and skills list are empty, as on most live rows.
const BODY =
  "Senior Software Engineer In Test. You will build test automation in TypeScript and Node.js, own our Playwright " +
  "suites and CI on GitHub Actions, and test services backed by PostgreSQL. Requirements: 5+ years of experience in " +
  "software testing or development; strong TypeScript and Node.js; experience with Playwright or Cypress.";

function seed() {
  db.tables = {
    jobs: [{
      id: ID, title: "Senior Software Engineer In Test", company: "Testco", company_id: "co-testco", company_slug: "testco",
      location: "Remote (Worldwide)", remote: true, is_remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide",
      job_type: "full-time", category: "engineering", country: "United States", country_code: "US", seniority: "senior",
      verified: true, source_type: "greenhouse", source: "greenhouse", status: "active", is_active: true, role_category: "qa",
      top_keywords: [], posted_at: iso(1), created_at: iso(1), first_seen_at: iso(1), discovered_at: iso(1), last_seen_at: iso(0),
      salary_text: null, salary_min: null, salary_max: null, currency: null, salary_period: null,
      apply_url: "https://jobs.testco.example/apply", description: "", skills: [],
      companies: { name: "Testco", logo_url: null, domain: "testco.example", canonical_domain: "www.testco.example", category: null },
    }],
    jobs_public: [],
    // With the measured length, as the table has carried since 27 Dec. Without it the feed fell back to reading the text
    // and every cell here passed while the live card was scored on nothing (rows 345 and 629, 1 Jan 2027).
    job_descriptions: [{ job_id: ID, description_text: BODY, description_chars: BODY.length }],
    // The two acceptance rows. Same shape as ID: description column empty, body in job_descriptions.
    // ...filled in below, after the base row exists.
    subscriptions: [{ user_id: "pro-1", status: "active", plan_id: "monthly", current_period_end: new Date(NOW + 864e6).toISOString(), grace_period_end: null, created_at: iso(24) }],
    user_preferences: ["free-1", "pro-1"].map((user_id) => ({ user_id, roles: ["QA Engineer"], experience_level: "senior", remote_preference: "any", locations: [], employment_types: [], categories: ["engineering"] })),
    onboarding_resume_profiles: ["free-1", "pro-1"].map((user_id) => ({
      user_id, parse_status: "parsed", source_storage_path: `resumes/${user_id}.pdf`,
      profile: { jobTitles: ["Senior QA Engineer", "SDET"], skills: ["TypeScript", "Node.js", "Playwright", "PostgreSQL"], preferredRoles: ["QA Engineer"], education: [], yearsOfExperience: 7, location: null },
    })),
    onboarding_resume_uploads: ["free-1", "pro-1"].map((user_id) => ({ user_id, storage_path: `resumes/${user_id}.pdf` })),
  };
  // The two live acceptance rows, built from the base row so every column the routes read is present.
  for (const [id, title, body, seniority, hours] of [
    [LIVE_DEEPINTENT, "Senior Software Engineer In Test", BODY, "senior", 6],
    [LIVE_BLACKDUCK, "Software Engineer - SDET 3", BODY_BLACKDUCK, "mid", 72],
  ] as const) {
    db.tables.jobs.push({ ...db.tables.jobs[0], id, title, seniority, posted_at: iso(hours), created_at: iso(hours), first_seen_at: iso(hours), discovered_at: iso(hours), last_seen_at: iso(0) });
    db.tables.job_descriptions.push({ job_id: id, description_text: body, description_chars: body.length });
  }
}

const req = (url: string, token: string) => new Request(`http://localhost${url}`, { headers: { authorization: `Bearer ${token}` } });
const cardOf = async (token: string, id: string) => {
  const { GET } = await import("@/app/api/jobs/recommended/route");
  const res = await GET(req("/api/jobs/recommended?pageSize=10", token));
  const body = await res.json();
  return { status: res.status, job: (body.jobs || []).find((j: any) => j.id === id) };
};
const card = (token: string) => cardOf(token, ID);
const freeDetailOf = async (token: string, id: string) => {
  const { GET } = await import("@/app/api/jobs/search/route");
  const res = await GET(req(`/api/jobs/search?id=${id}`, token));
  const body = await res.json();
  return { status: res.status, job: (body.jobs || [])[0] };
};
const freeDetail = (token: string) => freeDetailOf(token, ID);
const proDetailOf = async (token: string, id: string) => {
  const { GET } = await import("@/app/api/jobs/pro/route");
  const res = await GET(req(`/api/jobs/pro?id=${id}`, token));
  const body = await res.json();
  return { status: res.status, job: body.job };
};
const proDetail = (token: string) => proDetailOf(token, ID);
const sharesSum = (b: any) => b?.shares ? b.shares.skills + b.shares.experience + b.shares.seniority + b.shares.industry : null;

/** Every flag the two routes read, ON (production state 3 Dec). Shared cache has no Redis here, so it is bypassed. */
const ALL_FLAGS_ON = {
  TIER_CONTINUATION_ENABLED: "true", SHARED_RANKING_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "pool-acceptance-1",
  CM_EXCLUDED_SKILLS_RPC: "1", CM_PREFERRED_SKILLS_RANKING: "1", NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS: "true",
  NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true",
};

let client: any;
beforeAll(async () => {
  client = ((await import("@supabase/supabase-js")) as any).__client;
  await Promise.all([import("@/app/api/jobs/search/route"), import("@/app/api/jobs/recommended/route"), import("@/app/api/jobs/pro/route")]);
}, 60000);
beforeEach(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake", SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake", COMPANY_GROUP_ID_SECRET: SECRET, NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true", ...ALL_FLAGS_ON,
  });
  db.users = {
    "tok-free": { id: "free-1", email: "free@example.com", user_metadata: { is_pro: true } }, // client-editable claim must not unlock
    "tok-pro": { id: "pro-1", email: "pro@example.com", user_metadata: {} },
    // A signed-in reader with no preferences row: the relevance gate has nothing to apply, so this is the one
    // signed-in case that must see exactly the guest list.
    "tok-free-noanswers": { id: "free-noanswers", email: "noanswers@example.com", user_metadata: {} },
  };
  db.sessionToken = null;
  seed();
  (globalThis as any).__mockSupabaseClient = client;
});
afterEach(() => {
  for (const k of Object.keys(ALL_FLAGS_ON)) delete process.env[k];
  delete (globalThis as any).__mockSupabaseClient;
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("cell 1: column empty, stored body has content: the card and the detail print one number", () => {
  it("Free: feed card = search ?id= detail, and the skills part is measured from the body", async () => {
    const c = await card("tok-free");
    const d = await freeDetail("tok-free");
    expect(c.status).toBe(200);
    expect(d.status).toBe(200);
    expect(typeof c.job?.matchScore).toBe("number");
    expect(d.job?.matchScore).toBe(c.job.matchScore);
    // A Free card carries no breakdown; the revision hashes the inputs the number was computed from, so equal revisions
    // mean the two numbers came from the same text, not from two texts that happened to land on one number.
    expect(d.job?.scoreRevision).toBe(c.job?.scoreRevision);
    expect(d.job?.matchBreakdown?.skills, "skills measured, not silence").toBeGreaterThan(0);
  });

  it("Pro: feed card = pro ?id= detail, and the skills part is measured from the body", async () => {
    const c = await card("tok-pro");
    const d = await proDetail("tok-pro");
    expect(c.status).toBe(200);
    expect(d.status).toBe(200);
    expect(typeof c.job?.matchScore).toBe("number");
    expect(d.job?.matchScore).toBe(c.job.matchScore);
    expect(d.job?.matchBreakdown?.shares).toEqual(c.job?.matchBreakdown?.shares);
    expect(d.job?.matchBreakdown?.skills, "skills measured, not silence").toBeGreaterThan(0);
  });
});

describe("cell 2: on that same job, the detail's parts add up to the detail's number", () => {
  it.each([["Free", "tok-free", freeDetail], ["Pro", "tok-pro", proDetail]] as const)("%s", async (_name, token, read) => {
    const d = await read(token);
    expect(d.job?.matchBreakdown?.floorApplied).not.toBe(true);
    expect(sharesSum(d.job?.matchBreakdown)).toBe(d.job?.matchScore);
  });
});

describe("one input rule: every surface that prints a number scores the row through descriptionRead", () => {
  // A top-level import, not a require: the lint gate counts a new `require` as a new warning, and the baseline is
  // not the place to record a file that was added today.
  const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
  it.each([
    ["src/app/api/jobs/recommended/route.ts", "hydrateScoreInputRow("],
    ["src/app/api/jobs/search/route.ts", "hydrateScoreInputRow("],
    ["src/app/api/jobs/pro/route.ts", "scoreInputRow(row, descMap.get(job.id))"],
    ["src/lib/jobs/deadlineFallback.ts", "scoreInputRow(row, descMap.get(String(row.id)))"],
  ])("%s", (file, call) => {
    const src = read(file);
    expect(src).toContain(call);
    // No surface assigns a resolved body by hand any more: a second spelling of the rule is how two numbers start.
    expect(src).not.toMatch(/\.description = descriptionRead\.text/);
  });

  it("scoreInputRow leaves the caller's row as read and resolves the copy", async () => {
    const { scoreInputRow } = await import("@/lib/jobs/descriptionRead");
    const row = { id: ID, description: "" };
    const scored = scoreInputRow(row, { state: "stored", text: BODY });
    expect(row.description).toBe("");
    expect(scored.description).toBe(BODY);
    expect(scoreInputRow({ id: ID, description: "own text" }, undefined).description).toBe("own text");
  });
});

/**
 * Rows 345 and 629 (1 Jan 2027). Row 629 is one job reading 35 on the card and 57 in the detail, in one session. The live
 * job is not in the repo, so this is a made-up one that gives the same pair of numbers for the same reason: the column is
 * empty, the body is in job_descriptions with its length measured, and only the detail read the body.
 */
describe("rows 345 and 629: a job whose text is only in job_descriptions is scored on it, on the card too", () => {
  const CASE = "35575757-3557-4557-8557-355735573557";
  const CASE_BODY =
    "We are looking for someone to join the team and work on internal tools with TypeScript, Node.js, Playwright, " +
    "PostgreSQL. Requirements: 10+ years of experience in a similar role.";
  const addCase = (body: string | null) => {
    db.tables.jobs.push({ ...db.tables.jobs[0], id: CASE, title: "Engineering Manager", role_category: "management", posted_at: iso(2), created_at: iso(2), first_seen_at: iso(2), discovered_at: iso(2) });
    if (body !== null) db.tables.job_descriptions.push({ job_id: CASE, description_text: body, description_chars: body.length });
  };

  it.each([["Free", "tok-free", freeDetailOf], ["Pro", "tok-pro", proDetailOf]] as const)("%s: 57 on the card and 57 in the detail, not 35 and 57", async (_plan, token, detailOf) => {
    addCase(CASE_BODY);
    const c = await cardOf(token, CASE);
    const d = await detailOf(token, CASE);
    expect(d.job?.matchScore, "the detail").toBe(57);
    expect(c.job?.matchScore, "the card").toBe(57);
    expect(c.job?.scoreRevision, "made from the same inputs").toBe(d.job?.scoreRevision);
  });

  // The limit of this fix, pinned so nobody reads the cell above as more than it is: with no text in either place the
  // two surfaces agree, and they agree on a number made without any.
  it.each([["Free", "tok-free", freeDetailOf], ["Pro", "tok-pro", proDetailOf]] as const)("%s: with no text in either place, both still print 35", async (_plan, token, detailOf) => {
    addCase(null);
    const c = await cardOf(token, CASE);
    const d = await detailOf(token, CASE);
    expect([c.job?.matchScore, d.job?.matchScore]).toEqual([35, 35]);
    expect(c.job?.descriptionState, "the card says there is no text").toBe("empty");
  });

  it("the text that scored the card does not travel on it, masked or open", async () => {
    addCase(CASE_BODY);
    const { GET } = await import("@/app/api/jobs/recommended/route");
    for (const token of ["tok-free", "tok-pro"]) {
      const text = await (await GET(req("/api/jobs/recommended?pageSize=10", token))).text();
      expect(text, token).toContain(CASE);
      expect(text, token).not.toContain("work on internal tools");
    }
  });
});

// The fallback path (moved out of the score series, owner 25 Dec 16:23). The deadline fallback is a real path: when
// the response deadline fires, cheapDegradedResponse answers the page. This cell drives it directly - it does not
// load cold and does not claim a cold load takes it; that premise was never measured and the 16:19 capture went
// against it. The claim is only that, when the fallback does answer, its card prints the number the ranked card and
// the detail print for the same job and reader, from the same inputs.
describe("the deadline fallback, driven directly: its card prints the number the ranked card and the detail print", () => {
  it("Pro: fallback card = ranked card = pro ?id= detail, same scoreRevision", async () => {
    const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
    const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
    const ranked = await card("tok-pro");
    const detail = await proDetail("tok-pro");
    // No answers handed over: the fallback resolves the reader itself, as it does on a load whose pre-pool reads ran out.
    const res = await cheapDegradedResponse(
      req("/api/jobs/recommended?page=1&pageSize=10", "tok-pro"), recommendationTiming(null), 900, 800, undefined,
      { isPro: true, userId: "pro-1" }, { server: [], stage: [], on: false }, Date.now() + 3000,
    );
    const fallbackJob = ((await res.json()).jobs || []).find((j: any) => j.id === ID);
    expect(typeof detail.job?.matchScore).toBe("number");
    expect(fallbackJob?.matchScore, "fallback card").toBe(detail.job.matchScore);
    expect(ranked.job?.matchScore, "ranked card").toBe(detail.job.matchScore);
    expect(fallbackJob?.scoreRevision, "same inputs on the fallback card").toBe(detail.job?.scoreRevision);
  });
});

// Cell 3 (owner's acceptance set, 25 Dec): the two rows that were wrong live, driven through the real handlers, one
// number per reader. Card and detail are compared within an account - a Free reader and a Pro reader may legitimately
// differ on paid inputs, so cross-plan equality is not asserted here, only cross-surface equality for the same reader.
describe("cell 3: the two live rows print one number on the card and in the detail", () => {
  it.each([[LIVE_DEEPINTENT], [LIVE_BLACKDUCK]])("%s", async (id) => {
    const proCard = await cardOf("tok-pro", id);
    const proPage = await proDetailOf("tok-pro", id);
    const freeCard = await cardOf("tok-free", id);
    const freePage = await freeDetailOf("tok-free", id);

    expect(typeof proCard.job?.matchScore, "the Pro card carries a number").toBe("number");
    expect(proPage.job?.matchScore, "Pro card = Pro detail").toBe(proCard.job.matchScore);
    expect(proPage.job?.scoreRevision, "same inputs on both surfaces").toBe(proCard.job?.scoreRevision);

    expect(typeof freeCard.job?.matchScore, "the Free card carries a number").toBe("number");
    expect(freePage.job?.matchScore, "Free card = Free detail").toBe(freeCard.job.matchScore);
    expect(freePage.job?.scoreRevision, "same inputs on both surfaces").toBe(freeCard.job?.scoreRevision);

    // The detail's own arithmetic: its parts add up to the number it prints, and skills was measured, not silent.
    const b = proPage.job?.matchBreakdown;
    expect(b?.skills, "skills measured from the body, not silence").toBeGreaterThan(0);
    expect(sharesSum(b), "parts add up to the printed number").toBe(proPage.job.matchScore);
  });
});

// Cell 4: the guard against a fifth surface. `stored === undefined` means the id was never asked for, and
// resolveDescriptionRead answers it "unavailable" rather than "empty" precisely so a missed id cannot masquerade as a
// posting with no body - but both score as empty text, so the only place the difference can be caught is at the call
// site. Every surface must therefore hydrate the row it serves: a served row that never went through
// hydrateScoreInputRow carries no descriptionState, and that is what this cell fails on.
describe("cell 4: every surface hydrates the row it scores, so an unrequested body cannot pass as an empty one", () => {
  const surfaces = [
    ["feed", "tok-pro", async (t: string) => (await cardOf(t, LIVE_DEEPINTENT)).job, "feed"],
    ["search ?id=", "tok-free", async (t: string) => (await freeDetailOf(t, LIVE_DEEPINTENT)).job, "detail"],
    ["pro ?id=", "tok-pro", async (t: string) => (await proDetailOf(t, LIVE_DEEPINTENT)).job, "detail"],
  ] as const;

  it.each(surfaces)("%s serves a row it hydrated", async (_name, token, read) => {
    const job: any = await (read as any)(token);
    expect(job, "the surface served the row").toBeTruthy();
    // The hydrate writes the state beside the body. Absent means the call site scored and served the row as read.
    expect(job.descriptionState, "hydrateScoreInputRow ran on the row this surface served").toBeTruthy();
    // And the number, when there is one, came from a scored row: an unscored row has neither.
    if (typeof job.matchScore === "number") expect(typeof job.scoreRevision).toBe("string");
  });

  it("the resolver keeps an unrequested body distinguishable from an empty one", async () => {
    const { resolveDescriptionRead } = await import("@/lib/jobs/descriptionRead");
    // The id was never asked for: a call-site bug, and it must not look like a posting with no body.
    expect(resolveDescriptionRead("", undefined).state).toBe("unavailable");
    // The posting genuinely has no stored body: a state the page may word, not a bug.
    expect(resolveDescriptionRead("", { state: "none", text: "" }).state).toBe("empty");
    // A failed stored read is its own state, and neither of the two above.
    expect(resolveDescriptionRead("", { state: "unavailable", text: "" }).state).toBe("unavailable");
  });
});
