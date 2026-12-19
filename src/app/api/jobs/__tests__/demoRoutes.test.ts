import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cf = vi.hoisted(() => ({ env: undefined as Record<string, any> | undefined }));
const db = vi.hoisted(() => ({
  idRows: [] as Array<{ id: string }>,
  jobRows: [] as any[],
  error: null as any,
  signedInUser: null as any,
  /** Every auth user update the routes make, in order: the tour's start and its clearing are writes worth pinning. */
  updates: [] as Array<{ id: string; payload: any }>,
  /**
   * How many times a route reached for the admin client. A guest read must never touch the corpus, and the way that
   * promise fails silently is the query running and its answer being ignored - which no assertion on the payload can
   * see, because the sample serves the same rows either way.
   */
  adminCalls: 0,
  /** Every query the routes make against the jobs table. A guest path must make none. */
  jobsQueries: 0,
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
    getSupabaseAdminClient: () => {
      db.adminCalls += 1;
      return ({
      from: (table: string) => {
        if (table === "jobs") db.jobsQueries += 1;
        return builder(() => ({ data: db.jobRows.length ? db.jobRows : db.idRows, error: db.error }));
      },
      auth: {
        getUser: async () => ({ data: { user: db.signedInUser } }),
        admin: {
          updateUserById: async (id: string, payload: any) => {
            db.updates.push({ id, payload });
            return { error: null };
          },
        },
      },
      });
    },
  };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: db.signedInUser } }) } }),
}));

/**
 * The guest demo's pinned sample.
 *
 * Main, 16 Dec 2026: no guest request may touch the job corpus, so a guest tour is served from
 * src/lib/demo/demoSample.generated.json and from nothing else. That file ships empty until the ingest lane runs the
 * generator, so these tests drive a fixture sample of the same shape instead of the committed file: the corpus mocks
 * above must have no effect on a guest read, and a test that passed by reading them would be testing the old path.
 *
 * The rows are built the way the generator builds them - the corpus row, with apply_url deleted - so the card the
 * routes serve is toDemoCard's own output.
 */
const sample = vi.hoisted(() => ({ rows: [] as any[] }));

vi.mock("@/lib/demo/demoSample", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    // The picker and the shape check stay real: they are the part worth testing. The signature is spelled out
    // deliberately - a zero-argument mock is what hid a call site passing the runtime env from the type check.
    readDemoSample: (_env?: Record<string, any>) =>
      sample.rows.length
        ? { version: 1, generatedAt: "2026-12-16T00:00:00.000Z", rows: sample.rows }
        : null,
  };
});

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
  // A hosted logo, not merely a URL: the mint only counts a logo we host (see isHostedLogoUrl). The resolver's Google
  // favicon fallback is a real URL and a blocked image, and it is what put a letter tile on every demo card live.
  logo_url: "https://szakevhxhwpeskidvtfs.supabase.co/storage/v1/object/public/company-logos/monke/logo.png",
});

beforeEach(async () => {
  db.idRows = IDS.map((id) => ({ id }));
  db.jobRows = [];
  db.error = null;
  db.signedInUser = null;
  db.updates = [];
  db.adminCalls = 0;
  db.jobsQueries = 0;
  cf.env = undefined;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  // Ten rows, one category, in IDS order: the pick of ten is then exactly IDS, which is what the guest tests assert.
  sample.rows = IDS.map((id) => {
    const row: any = { ...jobRow(id) };
    delete row.apply_url;
    return { id, category: "engineering", postedAt: row.posted_at, row };
  });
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

/** A signed-in reader's mint: the branch that records the tour start and signs the seven-card window into the token. */
async function mintSignedInSession() {
  process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
  db.signedInUser = { id: "user-window", user_metadata: {} };
  db.jobRows = IDS.map(jobRow);
  const { POST } = await import("../demo/session/route");
  const res = await POST(
    new Request("https://careermonke.test/api/jobs/demo/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    })
  );
  return { res, body: await res.json() };
}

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
  it("names the guest page and signs it into a token", async () => {
    // The demo is three open cards followed by a masked list that keeps going, so a guest's session names a page
    // (DEMO_GUEST_MAX_IDS) rather than a taste. This fixture's sample holds ten, which is the page here.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    const { res, body } = await mintSession();
    expect(res.status).toBe(200);
    expect(body.ids).toEqual(IDS);
    expect(typeof body.token).toBe("string");
    expect(body.token.split(".")).toHaveLength(2);
  });

  it("mints the page with no category at all", async () => {
    // Owner, 15 Dec: "View jobs ke baad catagory mat dikhaoo". The guest answers nothing, so the route picks the page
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

  // Owner, 16 Dec 2026: one account runs the tour twice - a dummy one before payment and the real one after the
  // resume - so each tour has its own finished stamp and neither may block the other.
  it("gives a reader who has already had the dummy tour no second dummy window", async () => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-1", user_metadata: { demo_dummy_finished_at: "2026-12-15T02:00:00.000Z" } };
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

  it("does not let the real tour's stamp close the dummy tour", async () => {
    // The failure this guards: one key for both tours would tell a reader who has not paid that they have already had
    // the follow-up screen, which is the screen he asked to come back after signup.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-1", user_metadata: { post_onboarding_demo_at: "2026-12-15T02:00:00.000Z" } };
    db.jobRows = IDS.map(jobRow);
    const { POST } = await import("../demo/session/route");
    const res = await POST(
      new Request("https://careermonkey.test/api/jobs/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(res.status).toBe(200);
  });

  it("records the tour start in the same call that mints, and signs the window into the token", async () => {
    // Owner, 15 Dec: one writer, one clearer, one reader. The writer is this mint, in the same call that signs the ten
    // ids; the clearer is /api/demo/post-onboarding; the reader is isDemoTourLive, and it decides how many cards the
    // token opens so the read route never has to ask who is asking.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-1", user_metadata: {} };
    db.jobRows = IDS.map(jobRow);
    const { POST } = await import("../demo/session/route");
    const res = await POST(
      new Request("https://careermonke.test/api/jobs/demo/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(res.status).toBe(200);
    expect(db.updates).toHaveLength(1);
    const written = db.updates[0].payload.user_metadata.post_onboarding_demo_started_at;
    expect(typeof written).toBe("string");
    expect(Number.isFinite(Date.parse(written))).toBe(true);
    // Merged, not replaced: the account's other metadata survives the write.
    expect(db.updates[0].payload.user_metadata).not.toHaveProperty("post_onboarding_demo_at");
  });

  it("clears the tour start in the same write that records the finish", async () => {
    // One clearer. It clears as it records, so no window can outlive the stamp that says the reader is done.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-1", user_metadata: { post_onboarding_demo_started_at: "2026-12-15T07:00:00.000Z" } };
    const { POST } = await import("../../demo/post-onboarding/route");
    const res = await POST(
      new Request("https://careermonke.test/api/demo/post-onboarding", {
        method: "POST",
        headers: { authorization: "Bearer fixture-token" },
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.recorded).toBe(true);
    expect(db.updates).toHaveLength(1);
    const written = db.updates[0].payload.user_metadata;
    // This fixture account has no resume, so the tour it finished is the dummy one and the stamp says so. The real
    // tour keeps post_onboarding_demo_at for an account that does have a usable resume.
    expect(typeof written.demo_dummy_finished_at).toBe("string");
    expect(written.post_onboarding_demo_at).toBeUndefined();
    expect(written.post_onboarding_demo_started_at).toBeNull();
  });

  it("puts a real logo ahead of everything else, then fills the ten", async () => {
    // Owner, 15 Dec: a letter tile on a recognisable employer is what makes the demo look fake, so a hosted logo
    // outranks everything. Owner, same day: the tour shows ten cards, so a row without a logo comes after every real
    // one rather than taking a slot away from one - it is the last resort, not padding in the middle.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-1", user_metadata: {} };
    const withLogo = (n: number) => ({ ...jobRow(`22222222-2222-2222-2222-00000000000${n}`), logo_url: "https://szakevhxhwpeskidvtfs.supabase.co/storage/v1/object/public/company-logos/acme/logo.png" });
    const withoutLogo = (n: number) => ({ ...jobRow(`33333333-3333-3333-3333-00000000000${n}`), logo_url: null });
    // The resolver's Google favicon fallback is not a logo: the CSP's img-src does not allow google.com, so the card
    // renders a letter tile from it. Live on 15 Dec, every demo card did exactly that.
    const faviconOnly = (n: number) => ({
      ...jobRow(`44444444-4444-4444-4444-00000000000${n}`),
      logo_url: "https://www.google.com/s2/favicons?domain=anthropic.com&sz=128",
    });
    db.jobRows = [faviconOnly(1), withoutLogo(2), withoutLogo(3), withLogo(4), withLogo(5)];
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
    // Hosted logos first, then the rows with no logo at all, then the favicon-only rows: a blocked image ranks below an
    // empty slot because the empty slot at least does not promise a mark it cannot show.
    expect(body.ids).toEqual([withLogo(4).id, withLogo(5).id, withoutLogo(2).id, withoutLogo(3).id, faviconOnly(1).id]);
  });

  it("picks a row by the company's hosted mark when the job row carries none", async () => {
    // Owner, 15 Dec: the mark we host is on the company row, not the job row - 17,306 of 687,426 active jobs carry
    // jobs.logo_url, while 435,224 carry companies.logo_url. Ranking on the job column alone picked rows with no mark
    // at all while the employer's own mark sat one join away, which is why the live demo drew letter tiles.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-company-mark", user_metadata: {} };
    const HOSTED = "https://szakevhxhwpeskidvtfs.supabase.co/storage/v1/object/public/company-logos/acme/mark.png";
    const withCompanyMark = (n: number) => ({
      ...jobRow(`55555555-5555-5555-5555-00000000000${n}`),
      logo_url: null,
      companies: { logo_url: HOSTED, domain: "acme.example" },
    });
    const withoutAnyMark = (n: number) => ({
      ...jobRow(`66666666-6666-6666-6666-00000000000${n}`),
      logo_url: null,
      companies: null,
    });
    db.jobRows = [withoutAnyMark(1), withoutAnyMark(2), withCompanyMark(3), withCompanyMark(4)];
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
    // The company mark outranks an empty slot, and the rows with nothing still fill the ten after them.
    expect(body.ids).toEqual([withCompanyMark(3).id, withCompanyMark(4).id, withoutAnyMark(1).id, withoutAnyMark(2).id]);
  });

  it("ignores the ids the page sends, so a three-row page cannot produce a three-row demo", async () => {
    // Measured live on 15 Dec: the page minted a token naming the three rows its filtered feed held, and the tour ran
    // over three unscored cards. The ten are the route's own choice; a client list is a hint nobody reads any more.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    db.signedInUser = { id: "user-1", user_metadata: {} };
    db.jobRows = IDS.map((id) => jobRow(id));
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

  it("picks the named category's rows and never a row from outside it", async () => {
    // The sample holds 25 rows so every category the chooser offers has something. A guest tour shows three of them,
    // the named category first, then a top-up from the rest - a guest who picks a thin category still gets a tour, and
    // never a row the sample does not hold.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    const CATEGORIES = ["engineering", "healthcare", "sales", "marketing", "ai"];
    sample.rows = Array.from({ length: 25 }, (_, i) => {
      const id = `88888888-8888-8888-8888-${String(i).padStart(12, "0")}`;
      const row: any = { ...jobRow(id), category: CATEGORIES[i % CATEGORIES.length] };
      delete row.apply_url;
      return { id, category: row.category, postedAt: row.posted_at, row };
    });
    // A corpus that shares no id with the sample: if any guest path still reads it, the ids below cannot match.
    db.jobRows = IDS.map(jobRow);

    const { body } = await mintSession(); // category: engineering
    const engineering = sample.rows.filter((r) => r.category === "engineering").map((r) => r.id);
    // The page is the category's own rows, in the sample's order - no top-up from another category.
    expect(body.ids).toEqual(engineering);
    expect(new Set(body.ids).size).toBe(engineering.length);
    for (const id of body.ids) expect(sample.rows.some((r) => r.id === id)).toBe(true);
  });

  it("answers 404 when the sample is empty, and never falls back to the corpus", async () => {
    // The generated file ships empty until the ingest lane fills it. The honest answer is an empty state, not a query:
    // a fallback would put the corpus behind a public URL the first time the job is late. The corpus mock is full here
    // on purpose - if any path still reads it, this test returns 200 and fails.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    sample.rows = [];
    db.idRows = IDS.map((id) => ({ id }));
    db.jobRows = IDS.map(jobRow);
    const { res, body } = await mintSession();
    expect(res.status).toBe(404);
    expect(body.error).toBe("no_demo_jobs");
  });
});

describe("GET /api/jobs/demo", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
  });

  it("opens the card with the company's hosted mark, and a masked row carries none of it", async () => {
    // Owner, 15 Dec: the tour's open cards must show the real mark, and the rows beyond the window must carry nothing
    // in the response - including for a company whose mark we do host. The window is five rows since the owner's 18 Dec
    // rule ("Jo catagory pick karega uska 5 jobs okk"), so the same five open and the same five masked.
    const { body } = await mintSignedInSession();
    const HOSTED = "https://szakevhxhwpeskidvtfs.supabase.co/storage/v1/object/public/company-logos/acme/mark.png";
    db.jobRows = IDS.map((id) => ({
      ...jobRow(id),
      logo_url: null,
      companies: { logo_url: HOSTED, domain: "acme.example" },
    })).reverse();
    const { GET } = await import("../demo/route");
    const res = await GET(new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}`));
    const payload = await res.json();
    expect(payload.jobs.map((j: any) => j.comp_masked)).toEqual([
      false, false, false, false, false, true, true, true, true, true,
    ]);
    // Open rows: the company mark reaches the card, through both fields the card reads.
    expect(payload.jobs[0].companyLogoUrl).toBe(HOSTED);
    expect(payload.jobs[0].logoUrl).toBe(HOSTED);
    expect(payload.jobs[0].companyDomain).toBe("acme.example");
    expect(payload.jobs[4].companyLogoUrl).toBe(HOSTED);
    // Masked rows: same company, same hosted mark, and not one logo field leaves the server.
    for (const row of payload.jobs.slice(5)) {
      expect(row.comp_masked).toBe(true);
      expect(row.companyLogoUrl).toBeNull();
      expect(row.logoUrl).toBeNull();
      expect(row.logo).toBeNull();
      expect(row.companyDomain).toBeNull();
    }
  });

  it("serves the rows the token names, in the token's order, three open and the rest masked, with the ladder on all of them", async () => {
    // Owner, 19 Dec: "demo me na mene bola tha kii 3 jobs ko unmasked rakhna and baki sab masked list khtam naa hoo".
    // So the guest page is three open cards followed by a masked list that keeps going, and the dummy score stays on
    // every row because a score is not an identity field. This cell is where the whole guest contract is pinned: the
    // order, the boundary, the mask, the ladder, and the absence of every field the mask withholds. The fixture's
    // sample holds ten, which is the page here; the boundary is a count from the top, so a longer page does not move it.
    const { body } = await mintSession();
    db.jobRows = IDS.map(jobRow).reverse();
    const { GET } = await import("../demo/route");
    const res = await GET(new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}`));
    expect(res.status).toBe(200);
    const payload = await res.json();
    const { DEMO_DUMMY_SCORES } = await import("@/lib/demo/demoScore");

    // The page, in the token's order, whatever order the sample or the corpus happens to hold.
    expect(payload.jobs).toHaveLength(IDS.length);
    expect(payload.jobs.map((j: any) => j.id)).toEqual(IDS);

    // Three open from the top, everything after them masked - and masked by the server: the card blurs the employer
    // off comp_masked, and the place and the pay are not in the payload for a curious reader to find in the response.
    expect(payload.jobs.map((j: any) => j.comp_masked)).toEqual([
      false, false, false, true, true, true, true, true, true, true,
    ]);
    for (const row of payload.jobs.slice(0, 3)) {
      expect(row.location).toBe("Toronto, ON");
      expect(row.salary).toContain("140");
      expect(row.logoUrl).toBeTruthy();
    }
    for (const row of payload.jobs.slice(3)) {
      expect(row.comp_masked).toBe(true);
      expect(row.location).toBe("");
      expect(row.salary).toBe("");
      expect(row.logo).toBeNull();
      expect(row.logoUrl).toBeNull();
      expect(row.companyLogoUrl).toBeNull();
      expect(row.companyDomain).toBeNull();
    }
    // The company's name is the one field the mask has never withheld server-side: every masked card in the app carries
    // it and the card draws "Verified Employer" over it instead. Withheld means not shown, and the card's own test is
    // where the blur is asserted.
    expect(payload.jobs[3].company).toBe("Monke Labs");

    // And the number is on every row, in tour order, on the rows the mask closed included.
    expect(payload.jobs.map((j: any) => j.score)).toEqual([...DEMO_DUMMY_SCORES].slice(0, IDS.length));
  });

  it("opens the first five rows and masks the five beyond the window, scores included", async () => {
    // Owner, 18 Dec: "Jo catagory pick karega uska 5 jobs okk" and "niche ka score b masked kardena". The five open
    // rows carry place and pay; the five beyond keep the masking every other surface applies, and carry no score
    // either - the number is part of what the mask withholds, not a separate courtesy.
    const { body } = await mintSignedInSession();
    db.jobRows = IDS.map(jobRow).reverse();
    const { GET } = await import("../demo/route");
    const res = await GET(new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}`));
    const payload = await res.json();
    expect(payload.jobs.map((j: any) => j.comp_masked)).toEqual([
      false, false, false, false, false, true, true, true, true, true,
    ]);
    expect(payload.jobs[4].location).toBe("Toronto, ON");
    expect(payload.jobs[4].salary).toContain("140");
    expect(payload.jobs[4].score).not.toBeNull();
    expect(payload.jobs[5].location).toBe("");
    expect(payload.jobs[5].salary).toBe("");
    expect(payload.jobs[5].score).toBeNull();
    expect(payload.jobs[9].location).toBe("");
    expect(payload.jobs[9].salary).toBe("");
    expect(payload.jobs[9].score).toBeNull();
  });

  it("opens the row it is asked for, even beyond the window, because that read is the post-pricing return", async () => {
    const { body } = await mintSignedInSession();
    db.jobRows = [jobRow(IDS[8])];
    const { GET } = await import("../demo/route");
    const res = await GET(new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}&id=${IDS[8]}`));
    const payload = await res.json();
    expect(payload.jobs).toHaveLength(1);
    expect(payload.jobs[0].comp_masked).toBe(false);
    expect(payload.jobs[0].location).toBe("Toronto, ON");
  });

  it("serves one row when the id is in the token, and nothing when it is not", async () => {
    const { body } = await mintSession();
    db.jobRows = [jobRow(IDS[0])];
    const { GET } = await import("../demo/route");
    const ok = await GET(new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}&id=${IDS[0]}`));
    expect(ok.status).toBe(200);
    const one = await ok.json();
    expect(one.jobs).toHaveLength(1);
    // A guest has no post-pricing return - that single-row read is the signed-in reader's - so naming one id does not
    // open it: the row's position in the token decides, and this one is the first. It carries the ladder number the
    // list read gave it (owner, 19 Dec).
    expect(one.jobs[0].comp_masked).toBe(false);
    expect(one.jobs[0].location).toBe("Toronto, ON");
    expect(one.jobs[0].score).toBe(86);

    // The fourth card, asked for on its own: still masked. Read off the request instead of the token this comes back
    // as index 0 and open, which is the whole page unmasked one id at a time.
    const beyond = await GET(
      new Request(`https://careermonke.test/api/jobs/demo?token=${body.token}&id=${IDS[4]}`)
    );
    expect(beyond.status).toBe(200);
    const fourth = (await beyond.json()).jobs[0];
    expect(fourth.comp_masked).toBe(true);
    expect(fourth.location).toBe("");
    expect(fourth.salary).toBe("");
    // Its own rung of the ladder, not the first rung: the number follows the row's place in the tour.
    expect(fourth.score).toBe(71);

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

  it("never reaches the corpus on a guest read: no admin client, no query", async () => {
    // The promise this patch rests on is that a guest read cannot touch the jobs table. The payload cannot prove it:
    // the sample serves the same rows whether the query ran or not, and with a corpus that shares no id with the
    // sample the old code ran the query, threw the answer away and passed. So this asserts the reach itself - the
    // admin client is never constructed on a guest read.
    const { body } = await mintSession();
    db.adminCalls = 0;
  db.jobsQueries = 0;
    const { GET } = await import("../demo/route");
    const res = await GET(new Request(`https://careermonke.test/api/jobs/demo?token=${encodeURIComponent(body.token)}`));
    expect(res.status).toBe(200);
    expect((await res.json()).jobs).toHaveLength(IDS.length);
    expect(db.adminCalls).toBe(0);
    expect(db.jobsQueries).toBe(0);

    // A signed-in token still reads the corpus: the check above is about the guest path, not about the client.
    const signedIn = await mintSignedInSession();
    db.adminCalls = 0;
  db.jobsQueries = 0;
    const signedInRead = await GET(
      new Request(`https://careermonke.test/api/jobs/demo?token=${encodeURIComponent(signedIn.body.token)}`)
    );
    expect(signedInRead.status).toBe(200);
    expect(db.adminCalls).toBeGreaterThan(0);
  });

  it("refuses a token it did not sign", async () => {
    const { GET } = await import("../demo/route");
    const res = await GET(new Request("https://careermonke.test/api/jobs/demo?token=abc.def"));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("invalid_token");
  });
});

describe("the score the demo shows", () => {
  it("sends the dummy ladder on every guest row, masked rows included, and computes nothing from a profile", async () => {
    // Owner, 16 Dec 2026: "demo demo ka score jo hoga wo dummy rakhna". A guest has no resume, so a score derived from
    // a sample profile would be a real computation presented as the reader's own. This asserts the constant ladder and
    // that no scoring input reaches the payload.
    // Owner, 19 Dec: the ladder is also the assertion that caught the regression this patch replaces - with the score
    // gated on the open window, every guest row is closed and all three numbers came back null, so the tour's first
    // step had nothing to point at. It stays, and it is stated on masked rows rather than beside them.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    const { body: session } = await mintSession();
    db.jobRows = [jobRow(IDS[0])];

    const { GET } = await import("../demo/route");
    const res = await GET(
      new Request(`https://careermonke.test/api/jobs/demo?token=${encodeURIComponent(session.token)}`)
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const open = body.jobs[0];
    const card = body.jobs[body.jobs.length - 1];

    const { DEMO_DUMMY_SCORES } = await import("@/lib/demo/demoScore");
    expect(body.jobs.map((j: any) => j.score)).toEqual([...DEMO_DUMMY_SCORES].slice(0, body.jobs.length));
    // Spelled out as well as derived: a change to the ladder is a change to what every guest sees, so it has to be a
    // deliberate edit to this line and not only to the constant. One rung per card the page can hold, so a full page
    // still reads as a ranking instead of one number repeated from the tenth row on.
    expect(body.jobs.map((j: any) => j.score)).toEqual([86, 81, 78, 74, 71, 69, 66, 63, 61, 58]);
    expect(open.score).toBe(DEMO_DUMMY_SCORES[0]);
    expect(open.comp_masked).toBe(false);
    // Scored and masked at once: the number is not part of what the mask withholds.
    expect(card.comp_masked).toBe(true);
    expect(card.location).toBe("");
    expect(card.salary).toBe("");
    expect(card.score).toBe(DEMO_DUMMY_SCORES[body.jobs.length - 1]);
    // The guest's Apply is a signup button with no URL behind it, and the sample never carried one to begin with.
    for (const row of [open, card]) {
      expect(row.applyUrl).toBe("");
      expect(row.applyDestination).toBeNull();
    }

    const keys = Object.keys(card).sort();
    expect(keys).toEqual(
      [
        "applyDestination", "applyUrl", "category", "company", "companyId", "company_id", "comp_masked", "country",
        "date", "firstSeenAt", "id", "is_remote", "location", "logo", "postedAt", "remote", "remoteEligibility",
        "remoteScope", "role_category", "salary", "score", "title", "top_keywords", "type",
        // The hosted company mark and its domain, added 15 Dec so an open demo card can draw the employer's real mark
        // instead of a letter tile. A masked card carries all three as null.
        "companyLogoUrl", "companyDomain", "logoUrl",
        // Added 19 Dec, when the guest branch started applying the same mask every other surface applies: the mask
        // empties the pay through these two fields as well, so a masked row carries null in them rather than a value
        // the card does not read today and a later card might.
        "salary_display", "salary_original",
      ].sort()
    );
    expect(JSON.stringify(body)).not.toMatch(/sample|resumeProfile|jobTitles/i);
  });

  it("carries a rung of its own on a full page, so the last ten cards are not one number repeated", async () => {
    // The fixture's ten rows cannot see a ladder that stops at ten: past its end the ladder repeats its last value, so
    // a ten-rung constant and a thirty-rung one read the same on a ten-row page. A page the size of the guest's real
    // one is what pins the ladder against the sample's own per-category count.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    sample.rows = Array.from({ length: 30 }, (_, i) => {
      const id = `22222222-2222-2222-2222-${String(i).padStart(12, "0")}`;
      const row: any = { ...jobRow(id), posted_at: `2026-12-${String(13 - (i % 10)).padStart(2, "0")}T10:00:00.000Z` };
      delete row.apply_url;
      return { id, category: "engineering", postedAt: row.posted_at, row };
    });
    const { body: session } = await mintSession();
    expect(session.ids).toHaveLength(30);

    const { GET } = await import("../demo/route");
    const res = await GET(
      new Request(`https://careermonke.test/api/jobs/demo?token=${encodeURIComponent(session.token)}`)
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const { DEMO_DUMMY_SCORES } = await import("@/lib/demo/demoScore");
    expect(body.jobs).toHaveLength(30);
    expect(body.jobs.map((j: any) => j.score)).toEqual([...DEMO_DUMMY_SCORES]);
    expect(new Set(body.jobs.map((j: any) => j.score)).size).toBe(30);
    expect(body.jobs[29].score).toBe(DEMO_DUMMY_SCORES[DEMO_DUMMY_SCORES.length - 1]);
    // The boundary is a count from the top and does not move with the page: three open, twenty-seven masked.
    expect(body.jobs.slice(0, 3).every((j: any) => j.comp_masked === false)).toBe(true);
    expect(body.jobs.slice(3).every((j: any) => j.comp_masked === true)).toBe(true);
  });

  it("is a ladder: one falling rung per card in tour order, and the same rungs for any rows", async () => {
    // A guest seeing a real score would be worse than seeing none, and identical numbers would pass a test that only
    // checked "not null". So: distinct, falling in tour order, and identical over a completely different set of rows -
    // the last being what proves the number is a constant of the position and not something computed from the jobs the
    // guest happened to get.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    // Owner, 19 Dec 2026: a chosen category shows its own rows and nothing else, so a mint for "engineering" against a
    // sample that now holds only sales rows is an honest empty demo (404) - not a top-up. The second half therefore
    // asks for the category its fixture rows actually carry, which is what the case is about: different rows, same
    // three numbers.
    const readLadder = async (category = "engineering") => {
      const { POST } = await import("../demo/session/route");
      const minted = await POST(
        new Request("https://careermonke.test/api/jobs/demo/session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ category }),
        })
      );
      const session = await minted.json();
      const { GET } = await import("../demo/route");
      const res = await GET(
        new Request(`https://careermonke.test/api/jobs/demo?token=${encodeURIComponent(session.token)}`)
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      // The whole page, and a rung of its own on each card: three distinct numbers was the assertion while the page
      // was three cards, and on a longer page it is satisfied by a ladder that stops at the third row.
      expect(body.jobs.length).toBeGreaterThan(3);
      expect(new Set(body.jobs.map((j: any) => j.score)).size).toBe(body.jobs.length);
      return body.jobs.map((j: any) => j.score);
    };

    const { DEMO_DUMMY_SCORES } = await import("@/lib/demo/demoScore");
    const first = await readLadder();
    expect(first).toEqual([...DEMO_DUMMY_SCORES].slice(0, first.length));
    for (let i = 1; i < first.length; i += 1) {
      expect(first[i]).toBeLessThan(first[i - 1]);
    }

    // A different category, different ids, different companies and pay: the same rungs, in the same order.
    sample.rows = Array.from({ length: 9 }, (_, i) => {
      const id = `77777777-7777-7777-7777-${String(i).padStart(12, "0")}`;
      const row: any = {
        ...jobRow(id),
        category: "sales",
        company: `Other Employer ${i + 1}`,
        location: "Berlin, Germany",
        salary_min: 90000,
        salary_max: 110000,
      };
      delete row.apply_url;
      return { id, category: "sales", postedAt: row.posted_at, row };
    });
    const sales = await readLadder("sales");
    expect(sales).toEqual(first.slice(0, sales.length));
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

  // Row 94, 18 Dec: these two cases drive the routes in a loop - eleven mints here, forty-six mints and reads below -
  // and both were sitting on vitest's 5,000ms default. The second one timed out in CI job 154191772361-style conditions
  // on a shard that ran 412s with 5,476 of 5,477 passing, blocking merges on PRs that do not touch them. They take
  // well under a second here; the ceilings below are headroom for a loaded shard, not a measurement of the route.
  it("serves the eleventh mint: the mint guard is a flood guard, not the guest's budget", async () => {
    // Live, 14 Dec: ten mints per ten minutes refused the eleventh category pick, which the tour itself invites.
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    for (let i = 0; i < 11; i += 1) {
      expect((await mintFor("engineering")).res.status).toBe(200);
    }
  }, 20000);

  it("counts a used category once however many times it is read, and refuses a new one past 40", async () => {
    process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
    // This case mints forty categories, and since 19 Dec a category with no rows in the sample is an honest empty demo
    // (404) rather than a topped-up one - so the fixture has to carry a row for each category the case will name. The
    // subject here is the session budget, not the sample's coverage; that is pickerCategories.test.ts's job.
    sample.rows = Array.from({ length: 41 }, (_, i) => {
      const category = i === 0 ? "engineering" : `cat-${i}`;
      const id = `88888888-8888-4888-8888-${String(i).padStart(12, "0")}`;
      const row: any = { ...jobRow(id), category };
      delete row.apply_url;
      return { id, category, postedAt: row.posted_at, row };
    });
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
  }, 20000);
});
