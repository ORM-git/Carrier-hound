import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cf = vi.hoisted(() => ({ env: undefined as Record<string, any> | undefined }));
const db = vi.hoisted(() => ({
  idRows: [] as Array<{ id: string }>,
  jobRows: [] as any[],
  error: null as any,
  signedInUser: null as any,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: cf.env }) }));

function builder(result: () => { data: any; error: any }) {
  const b: any = {
    select: () => b,
    or: () => b,
    eq: () => b,
    neq: () => b,
    not: () => b,
    order: () => b,
    limit: () => b,
    in: () => b,
    then: (resolve: any) => Promise.resolve(result()).then(resolve),
  };
  return b;
}

vi.mock("@/lib/ai/serviceHandler", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    getSupabaseAdminClient: () => ({
      from: () => builder(() => ({ data: db.jobRows.length ? db.jobRows : db.idRows, error: db.error })),
      auth: { getUser: async () => ({ data: { user: db.signedInUser } }) },
    }),
  };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: db.signedInUser } }) } }),
}));

const ENV_KEYS = ["NEXT_PUBLIC_GUEST_DEMO_ENABLED", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_KEY"];

const IDS = Array.from({ length: 10 }, (_, i) => `11111111-1111-1111-1111-00000000000${i % 10}`);
const jobRow = (id: string) => ({
  id,
  title: "Senior Backend Engineer",
  company: "Monke Labs",
  company_id: "co-1",
  location: "Toronto, ON",
  salary_text: null,
  salary_min: 140000,
  salary_max: 180000,
  currency: "USD",
  salary_period: "year",
  remote: true,
  is_remote: true,
  remote_scope: "canada",
  remote_eligibility: "canada",
  job_type: "full-time",
  category: "engineering",
  country: "Canada",
  country_code: "CA",
  posted_at: "2026-12-13T10:00:00.000Z",
  first_seen_at: "2026-12-13T11:00:00.000Z",
  role_category: "software",
  top_keywords: ["typescript"],
  apply_url: "https://boards.example.com/jobs/1",
  logo_url: "https://cdn.example.com/logo.png",
});

beforeEach(async () => {
  db.idRows = IDS.map((id) => ({ id }));
  db.jobRows = [];
  db.error = null;
  db.signedInUser = null;
  cf.env = undefined;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  // The mint limiter is in-process memory keyed by client IP, and every test in this file calls the same helper from
  // the same IP. This file now mints more than ten times (the flag-on cases mint too), so without a reset the eleventh
  // test onwards saw 429 where it expected a session - the "scores each card" case failed with 401 on a missing token,
  // which reads like an auth bug and is not one. Reset per test so the limiter's own case is the only one that
  // exercises the window.
  const { searchRateLimitStore } = await import("@/lib/api/sharedRateLimit");
  searchRateLimitStore.clear();
});

afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  cf.env = undefined;
});

async function mintSession() {
  const { POST } = await import("../demo/session/route");
  const res = await POST(
    new Request("https://careermonke.test/api/jobs/demo/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ category: "engineering" }),
    })
  );
  return { res, body: await res.json() };
}

describe("the demo routes while the flag is off", () => {
  it("answers 404 not_found from both routes when the kill switch is set", async () => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "0";
    const { res, body } = await mintSession();
    expect(res.status).toBe(404);
    expect(body.error).toBe("not_found");

    const { GET } = await import("../demo/route");
    const read = await GET(new Request("https://careermonke.test/api/jobs/demo?token=x.y"));
    expect(read.status).toBe(404);
    expect((await read.json()).error).toBe("not_found");
  });

  it("ships on with nothing set, and the override wins in both directions", async () => {
    // Owner, 14 Dec: the demo goes live by deploying code, so unset is ON.
    const unset = await mintSession();
    expect(unset.res.status).toBe(200);

    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "0";
    const off = await mintSession();
    expect(off.res.status).toBe(404);
    expect(off.body.error).toBe("not_found");

    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "false";
    expect((await mintSession()).res.status).toBe(404);

    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    expect((await mintSession()).res.status).toBe(200);
  });

  it("reads the flag from the runtime environment too, not only process.env", async () => {
    cf.env = { NEXT_PUBLIC_GUEST_DEMO_ENABLED: "1" };
    const { res } = await mintSession();
    expect(res.status).toBe(200);
  });
});

describe("POST /api/jobs/demo/session", () => {
  it("names ten ids and signs them into a token", async () => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    const { res, body } = await mintSession();
    expect(res.status).toBe(200);
    expect(body.ids).toEqual(IDS);
    expect(typeof body.token).toBe("string");
    expect(body.token.split(".")).toHaveLength(2);
  });

  it("mints the ten with no category at all", async () => {
    // Owner, 15 Dec: "View jobs ke baad catagory mat dikhaoo". The guest answers nothing, so the route picks the ten
    // itself - an empty body is the normal request now, not a bad_category.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    const { POST } = await import("../demo/session/route");
    const res = await POST(
      new Request("https://careermonke.test/api/jobs/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ids).toEqual(IDS);
    expect(typeof body.token).toBe("string");
  });

  it("mints for a signed-in reader, because the demo is theirs now", async () => {
    // Owner, 15 Dec: "View jobs ke baad sign up ke baad onboarding and resume upload then demo then pricing page".
    // The demo runs after sign-up, so a session is the normal caller, not a refusal.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-1", user_metadata: {} };
    // The ten have to be real rows now: company, place, category and a hosted logo.
    db.jobRows = IDS.slice(0, 3).map((id) => jobRow(id));
    const { POST } = await import("../demo/session/route");
    const res = await POST(
      new Request("https://careermonke.test/api/jobs/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ids.length).toBe(3);
    expect(typeof body.token).toBe("string");
  });

  it("gives a reader who has already had the demo no second window", async () => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-1", user_metadata: { post_onboarding_demo_at: "2026-12-15T02:00:00.000Z" } };
    const { POST } = await import("../demo/session/route");
    const res = await POST(
      new Request("https://careermonkey.test/api/jobs/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("already_demoed");
  });

  it("puts a real logo ahead of everything else, then fills the ten", async () => {
    // Owner, 15 Dec: a letter tile on a recognisable employer is what makes the demo look fake, so a hosted logo
    // outranks everything. Owner, same day: the tour shows ten cards, so a row without a logo comes after every real
    // one rather than taking a slot away from one - it is the last resort, not padding in the middle.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-1", user_metadata: {} };
    const withLogo = (n: number) => ({ ...jobRow(`22222222-2222-2222-2222-00000000000${n}`), logo_url: "https://cdn.example.test/logo.png" });
    const withoutLogo = (n: number) => ({ ...jobRow(`33333333-3333-3333-3333-00000000000${n}`), logo_url: null });
    db.jobRows = [withoutLogo(1), withoutLogo(2), withLogo(3), withLogo(4)];
    const { POST } = await import("../demo/session/route");
    const res = await POST(
      new Request("https://careermonke.test/api/jobs/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ids).toEqual([withLogo(3).id, withLogo(4).id, withoutLogo(1).id, withoutLogo(2).id]);
  });

  it("ignores the ids the page sends, so a three-row page cannot produce a three-row demo", async () => {
    // Measured live on 15 Dec: the page minted a token naming the three rows its filtered feed held, and the tour ran
    // over three unscored cards. The ten are the route's own choice; a client list is a hint nobody reads any more.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-1", user_metadata: {} };
    db.jobRows = IDS.map((id) => ({ ...jobRow(id), logo_url: "https://cdn.example.test/logo.png" }));
    const { POST } = await import("../demo/session/route");
    const res = await POST(
      new Request("https://careermonke.test/api/jobs/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: ["99999999-9999-9999-9999-999999999999"] }),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ids).toEqual(IDS);
    expect(body.ids).not.toContain("99999999-9999-9999-9999-999999999999");
  });

  it("refuses a category it will not query with", async () => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    const { POST } = await import("../demo/session/route");
    const res = await POST(
      new Request("https://careermonke.test/api/jobs/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category: "'; drop table jobs; --" }),
      })
    );
    expect(res.status).toBe(400);
  });

  it("answers 404 when the category has nothing active behind it", async () => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.idRows = [];
    const { res, body } = await mintSession();
    expect(res.status).toBe(404);
    expect(body.error).toBe("no_demo_jobs");
  });
});

describe("GET /api/jobs/demo", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
  });

  it("serves the ten rows the token names, in the token's order, unmasked", async () => {
    const { body } = await mintSession();
    db.jobRows = IDS.map(jobRow).reverse();
    const { GET } = await import("../demo/route");
    const res = await GET(new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}`));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.jobs).toHaveLength(10);
    expect(payload.jobs.map((j: any) => j.id)).toEqual(IDS);
    expect(payload.jobs[0].comp_masked).toBe(false);
    expect(payload.jobs[0].salary).toContain("140");
    expect(payload.jobs[0].location).toBe("Toronto, ON");
  });

  it("opens the top seven of the ten and leaves the rest masked, which is the demo window", async () => {
    // Owner, 15 Dec: while the tour runs the feed proves itself with a screenful - the top six or seven open - and the
    // rest of the ten stay masked. It has to be decided here: the card trusts comp_masked, so a client-side count would
    // have been decorative while this route marked all ten open.
    const { body } = await mintSession();
    db.jobRows = IDS.map(jobRow);
    const { GET } = await import("../demo/route");
    const res = await GET(new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}`));
    const payload = await res.json();
    expect(payload.jobs.map((j: any) => j.comp_masked)).toEqual([
      false, false, false, false, false, false, false, true, true, true,
    ]);
  });

  it("serves one row when the id is in the token, and nothing when it is not", async () => {
    const { body } = await mintSession();
    db.jobRows = [jobRow(IDS[0])];
    const { GET } = await import("../demo/route");
    const ok = await GET(new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}&id=${IDS[0]}`));
    expect(ok.status).toBe(200);
    expect((await ok.json()).jobs).toHaveLength(1);

    const outside = await GET(
      new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}&id=99999999-9999-9999-9999-999999999999`)
    );
    expect(outside.status).toBe(404);
    expect((await outside.json()).error).toBe("not_in_session");
  });

  it("says no-store on every answer, so a cached copy can never outlive the token", async () => {
    const { body } = await mintSession();
    db.jobRows = [jobRow(IDS[0])];
    const { GET } = await import("../demo/route");
    const ok = await GET(new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}`));
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const refused = await GET(new Request("https://careermonke.test/api/jobs/demo?token=abc.def"));
    expect(refused.headers.get("cache-control")).toBe("no-store");
    const { POST } = await import("../demo/session/route");
    const dark = await POST(
      new Request("https://careermonke.test/api/jobs/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category: "engineering" }),
      })
    );
    expect(dark.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a token it did not sign", async () => {
    const { GET } = await import("../demo/route");
    const res = await GET(new Request("https://careermonke.test/api/jobs/demo?token=abc.def"));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("invalid_token");
  });
});

describe("the score the demo shows", () => {
  it("scores each card against the sample profile and sends only the number", async () => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    const { body: session } = await mintSession();
    db.jobRows = [jobRow(IDS[0])];

    const { GET } = await import("../demo/route");
    const res = await GET(
      new Request(`https://careermonke.test/api/jobs/demo?token=${encodeURIComponent(session.token)}`)
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const card = body.jobs[0];

    expect(typeof card.score).toBe("number");
    expect(card.score).toBeGreaterThanOrEqual(0);
    expect(card.score).toBeLessThanOrEqual(100);

    const keys = Object.keys(card).sort();
    expect(keys).toEqual(
      [
        "applyDestination", "applyUrl", "category", "company", "companyId", "company_id", "comp_masked", "country",
        "date", "firstSeenAt", "id", "is_remote", "location", "logo", "postedAt", "remote", "remoteEligibility",
        "remoteScope", "role_category", "salary", "score", "title", "top_keywords", "type",
      ].sort()
    );
    expect(JSON.stringify(body)).not.toMatch(/sample|resumeProfile|jobTitles/i);
  });
});

describe("the guest budget", () => {
  async function mintFor(category: string) {
    const { POST } = await import("../demo/session/route");
    const res = await POST(
      new Request("https://careermonke.test/api/jobs/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category }),
      })
    );
    return { res, body: await res.json() };
  }

  async function readWith(token: string) {
    const { GET } = await import("../demo/route");
    const res = await GET(
      new Request(`https://careermonke.test/api/jobs/demo?token=${encodeURIComponent(token)}`)
    );
    return { res, body: await res.json() };
  }

  it("serves the eleventh mint: the mint guard is a flood guard, not the guest's budget", async () => {
    // Live, 14 Dec: ten mints per ten minutes refused the eleventh category pick, which the tour itself invites.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    for (let i = 0; i < 11; i += 1) {
      expect((await mintFor("engineering")).res.status).toBe(200);
    }
  });

  it("counts a used category once however many times it is read, and refuses a new one past 40", async () => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    const engineering = (await mintFor("engineering")).body.token;
    for (let i = 0; i < 5; i += 1) {
      expect((await readWith(engineering)).res.status).toBe(200);
    }

    // 39 more categories fill the 40-session budget; the whole catalog is 23, so a guest exploring every one of them
    // in a sitting never reaches this.
    for (let i = 1; i <= 39; i += 1) {
      const token = (await mintFor(`cat-${i}`)).body.token;
      expect((await readWith(token)).res.status).toBe(200);
    }

    const over = await readWith((await mintFor("cat-40")).body.token);
    expect(over.res.status).toBe(429);
    expect(over.body.error).toBe("rate_limited");
    expect(Number(over.res.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
