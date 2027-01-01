import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as any[],
  /** Off by default: the mock answers h.rows as they are. On: it applies the location and country filters, as Postgres would. */
  applyFilters: false,
  error: null as any,
  table: "",
  selectCols: "",
  selectOpts: null as any,
  ors: [] as string[],
  eqs: [] as Array<[string, any]>,
  range: null as any,
  isPro: false,
  planUnknown: false,
  user: { id: "user-1" } as any,
}));

/** One PostgREST or=() list against one row: only the operators the city filters use. */
function passes(expr: string, r: any): boolean {
  const items: string[] = [];
  let depth = 0;
  let quoted = false;
  let item = "";
  for (const ch of expr) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "(") depth++;
    else if (!quoted && ch === ")") depth--;
    if (ch === "," && !quoted && depth === 0) { items.push(item); item = ""; } else item += ch;
  }
  items.push(item);
  return items.some((it) => {
    const both = /^and\((or\(.*\)),(location\.imatch\.".*")\)$/.exec(it);
    if (both) return passes(both[1], r) && passes(both[2], r);
    if (it.startsWith("or(")) return passes(it.slice(3, -1), r);
    const [, col, op, val] = /^(\w+)\.(\w+)\.(.*)$/.exec(it)!;
    if (op === "is") return r[col] === null;
    if (op === "eq") return r[col] === val;
    if (op === "ilike") return String(r[col]).toLowerCase().includes(val.replaceAll("%", "").toLowerCase());
    if (op === "imatch") return new RegExp(val.replace(/^"|"$/g, "").replaceAll("\\y", "\\b"), "i").test(r[col]);
    throw new Error(`unread filter: ${it}`);
  });
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: h.user }, error: null }) },
    from: (table: string) => {
      h.table = table;
      const q: any = {};
      q.select = (cols: string, opts?: any) => {
        h.selectCols = cols;
        h.selectOpts = opts ?? null;
        return q;
      };
      q.or = (expr: string) => {
        h.ors.push(expr);
        return q;
      };
      q.eq = (col: string, val: any) => {
        h.eqs.push([col, val]);
        return q;
      };
      q.order = () => q;
      q.range = (a: number, b: number) => {
        h.range = [a, b];
        return q;
      };
      q.then = (resolve: any) => {
        const data = h.applyFilters
          ? h.rows.filter((r) => h.ors.filter((o) => /location|country_code/.test(o)).every((o) => passes(o, r))).slice(h.range[0], h.range[1] + 1)
          : h.rows;
        return Promise.resolve(h.error ? { data: null, error: h.error } : { data, error: null }).then(resolve);
      };
      return q;
    },
  }),
}));

vi.mock("@/lib/monitoring/tracing", () => ({ withRouteSpan: (_n: string, _r: any, fn: any) => fn() }));
// The route imports reportErrorToSentry; the old mock exported a different name, so the error path would have thrown
// inside its own catch. Pinned here because the service-key case is the first test that reaches it.
const sentry = vi.hoisted(() => ({ reported: [] as unknown[] }));
vi.mock("@/lib/monitoring/sentryErrorReporter", () => ({
  reportErrorToSentry: (err: unknown) => { sentry.reported.push(err); },
  reportRequestErrorToSentry: vi.fn(),
}));
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: async () => ({ isPro: h.isPro }),
  getServerEntitlementOrNull: async () => (h.planUnknown ? null : { isPro: h.isPro }),
}));

import { GET } from "../jobs/route";
import { radarCityBucket } from "@/lib/geo/radarCityBucket";

const row = {
  id: "job-1",
  title: "Senior Engineer",
  company: "Acme",
  location: "Oakland, CA",
  country_code: "US",
  remote_scope: "onsite",
  remote_eligibility: "unrestricted",
  job_type: "full_time",
  salary_text: "$180k",
  verified: true,
  source_type: "ats",
  apply_url: "https://acme.test/jobs/1",
  posted_at: "2026-12-01T00:00:00Z",
  discovered_at: "2026-12-02T00:00:00Z",
  last_seen_at: "2026-12-10T00:00:00Z",
  seniority: "senior",
  category: "software",
};

function call(qs: string, token?: string) {
  return GET(
    new Request(`http://localhost/api/radar/jobs?${qs}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
  );
}

beforeEach(() => {
  h.rows = [row];
  h.applyFilters = false;
  h.error = null;
  h.table = "";
  h.selectCols = "";
  h.selectOpts = null;
  h.ors = [];
  h.eqs = [];
  h.range = null;
  h.isPro = false;
  h.user = { id: "user-1" };
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
});

describe("a city named by its other spelling", () => {
  it("answers the Bengaluru pin for ?city=bangalore instead of UNKNOWN_CITY", async () => {
    // Live, 23 Dec 2026: 400 UNKNOWN_CITY here while ?city=bengaluru answered 200. The registry resolves 'bangalore'
    // as an alias of blr; only this route's lookup ignored aliases.
    const res = await call("city=bangalore");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBe(1);
  });

  it("refuses an alias two cities claim, and says which", async () => {
    const res = await call("city=gurgaon");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("AMBIGUOUS_CITY");
    // Both claimants are named, in the message and in the field, so a caller never has to guess which two it was.
    const serialized = JSON.stringify(body).toLowerCase();
    expect(serialized).toContain("gurugram");
    expect(serialized).toMatch(/delhi[ -]?ncr/);
  });
});

describe("the service key is required, not assumed", () => {
  it("names SUPABASE_SERVICE_ROLE_KEY instead of falling back to the anon key", async () => {
    sentry.reported.length = 0;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key-that-cannot-read-jobs";
    const res = await call("city=sf-bay");
    expect(res.status).toBe(503);
    // The anon key cannot read public.jobs, so the old fallback let checkRequiredEnv pass on a key that could not do
    // the job and the failure arrived later as a permission error. The error now names the variable that is missing.
    const reported = sentry.reported.map((e: any) => String(e?.message ?? e)).join(" | ");
    expect(reported).toContain("SUPABASE_SERVICE_ROLE_KEY");
  });
});

// The paid gate on the two logo fields. Without these cases the route can be un-gated and the whole suite stays green,
// because nothing else reads domain or logoUrl - which is how a paid field quietly becomes public.
describe("the paid gate on the logo fields", () => {
  const withLogos = {
    ...row,
    canonical_domain: "acme.example",
    logo_url: "https://cdn.acme.example/logo.png",
  };

  it("a paid reader gets the row's domain and logo url", async () => {
    h.rows = [withLogos];
    h.isPro = true;
    // The paid branch is only reached with a bearer token: the route reads the entitlement from the user the token
    // resolves to, so a test without one would assert the free branch and call it paid.
    const res = await call("city=sf-bay", "tok-paid");
    expect(res.status).toBe(200);
    const body = await res.json();
    const job = body.jobs.find((j: any) => j.id === "job-1");
    expect(job).toBeTruthy();
    expect(job.domain).toBe("acme.example");
    expect(job.logoUrl).toBe("https://cdn.acme.example/logo.png");
    // The columns have to be selected, or the paid branch has nothing to return.
    expect(h.selectCols).toContain("canonical_domain");
    expect(h.selectCols).toContain("logo_url");
  });

  it("a free reader gets neither field, so the gate cannot be dropped without this going red", async () => {
    h.rows = [withLogos];
    h.isPro = false;
    const res = await call("city=sf-bay", "tok-reader");
    expect(res.status).toBe(200);
    const body = await res.json();
    const job = body.jobs.find((j: any) => j.id === "job-1");
    expect(job).toBeTruthy();
    // Present and null rather than absent: the shape is stable for the card, the value is what is paid for.
    expect(job.domain).toBeNull();
    expect(job.logoUrl).toBeNull();
  });
});

describe("radar city bucket", () => {
  it("matches the pin's bucket: the display name plus word-bounded aliases", () => {
    const bucket = radarCityBucket("sf-bay");
    expect(bucket?.name).toBe("San Francisco");
    expect(bucket?.orFilter).toContain("location.ilike.%San Francisco%");
    // Aliases are word-bounded so a short one cannot match an unrelated city name.
    expect(bucket?.orFilter).toContain("location.imatch.\\ysf\\y");
    expect(bucket?.orFilter).toContain("location.imatch.\\ybay area\\y");
    expect(bucket?.orFilter).not.toContain("location.ilike.%sf%");
  });

  it("asks for the city's own country, or none, so Vancouver does not list Vancouver, WA", async () => {
    expect(radarCityBucket("vancouver")?.countryFilter).toBe("country_code.is.null,country_code.eq.CA");
    expect((await call("city=vancouver")).status).toBe(200);
    expect(h.ors).toContain("country_code.is.null,country_code.eq.CA");
    // A job with no code has to pass this one too: "Vancouver, WA" does not (cov_cities.test.ts reads the pattern).
    expect(h.ors).toContain(radarCityBucket("vancouver")?.uncodedFilter);
  });

  // What the live read of row 621 found, kept: a page of 25 holds 25 jobs of the pin's own country.
  it.each([
    ["london", "GB", "London, United Kingdom", ["London, ON", "London, Madison County, OH", "London, KY"]],
    ["vancouver", "CA", "Vancouver, BC", ["Vancouver, Clark County, WA", "Richmond, VA", "Richmond, VIC"]],
  ])("a page of 25 for %s is 25 of 25 %s", async (city, code, home, abroad) => {
    h.isPro = true;
    h.applyFilters = true;
    h.rows = Array.from({ length: 30 }, (_, i) => [
      { ...row, id: `away-coded-${i}`, location: abroad[i % 3], country_code: "US" },
      { ...row, id: `away-uncoded-${i}`, location: abroad[i % 3], country_code: null },
      { ...row, id: `home-${i}`, location: home, country_code: code },
    ]).flat();
    const body = await (await call(`city=${city}&pageSize=25`, "token")).json();
    expect(body.jobs).toHaveLength(25);
    expect(body.jobs.filter((j: any) => j.countryCode === code)).toHaveLength(25);
    expect(body.hasNextPage).toBe(true);
  });

  it("resolves by display name as well as by id, and rejects anything unknown", () => {
    expect(radarCityBucket("San Francisco")?.id).toBe("sf-bay");
    expect(radarCityBucket("Nowhere")).toBeNull();
  });
});

describe("GET /api/radar/jobs", () => {
  it("filters on the base table, never on the masked view, and asks for no count", async () => {
    const res = await call("city=sf-bay");
    expect(res.status).toBe(200);
    expect(h.table).toBe("jobs");
    // The masked view is what broke the drawer: location is '' there for every non-paying reader.
    expect(h.table).not.toBe("jobs_public");
    expect(h.selectOpts).toBeNull();
    expect(h.selectCols).toContain("location");
    expect(h.ors[0]).toContain("source_type.neq.jobspy");
    expect(h.ors.join(" ")).toContain("location.imatch.\\ysf\\y");
    expect(h.eqs).toContainEqual(["is_active", true]);
    expect(h.eqs).toContainEqual(["status", "active"]);
    // pageSize + 1 so hasNextPage needs no count.
    expect(h.range).toEqual([0, 10]);
  });

  it("masks company, salary, apply link and location for a viewer who is not paying", async () => {
    const res = await call("city=sf-bay");
    const body = await res.json();
    expect(body.jobs[0].company).toBe("Verified Employer");
    expect(body.jobs[0].salaryText).toBeNull();
    expect(body.jobs[0].applyUrl).toBeNull();
    // The pin the reader clicked, not a location the view would have hidden.
    expect(body.jobs[0].location).toBe("San Francisco");
    expect(body.isPaid).toBe(false);
  });

  it("returns the real row to a paying viewer", async () => {
    h.isPro = true;
    const res = await call("city=sf-bay", "token");
    const body = await res.json();
    expect(body.jobs[0].company).toBe("Acme");
    expect(body.jobs[0].salaryText).toBe("$180k");
    expect(body.jobs[0].location).toBe("Oakland, CA");
    expect(body.isPaid).toBe(true);
  });

  it("fills the drawer's logo slots from the company row, which is where the mark actually lives", async () => {
    // AECOM in production: companies.domain = aecom.com and a mirrored PNG, while all 3,084 active jobs carry a
    // null jobs.logo_url and a null canonical_domain. The chain got nothing and the panel drew a green "A".
    h.isPro = true;
    h.rows = [
      {
        ...row,
        logo_url: null,
        canonical_domain: null,
        companies: { logo_url: "https://cdn.test/aecom.png", domain: "aecom.com" },
      },
    ];
    const body = await (await call("city=sf-bay", "token")).json();
    expect(body.jobs[0].companyLogoUrl).toBe("https://cdn.test/aecom.png");
    expect(body.jobs[0].domain).toBe("aecom.com");
    // The job-level slot stays the job-level value: the chain's own precedence decides which one renders.
    expect(body.jobs[0].logoUrl).toBeNull();
  });

  it("keeps the job-level logo when the company has none, and the job domain when it is the only one", async () => {
    h.isPro = true;
    h.rows = [
      { ...row, logo_url: "https://jobs.test/acme.png", canonical_domain: "acme.test", companies: null },
    ];
    const body = await (await call("city=sf-bay", "token")).json();
    expect(body.jobs[0].logoUrl).toBe("https://jobs.test/acme.png");
    expect(body.jobs[0].companyLogoUrl).toBeNull();
    expect(body.jobs[0].domain).toBe("acme.test");
  });

  it("masks the company logo and domain for a viewer who is not paying", async () => {
    h.rows = [
      {
        ...row,
        canonical_domain: "aecom.com",
        companies: { logo_url: "https://cdn.test/aecom.png", domain: "aecom.com" },
      },
    ];
    const body = await (await call("city=sf-bay")).json();
    // A logo names the employer the mask is hiding, so it is gated with the name.
    expect(body.jobs[0].companyLogoUrl).toBeNull();
    expect(body.jobs[0].domain).toBeNull();
  });

  it("reports hasNextPage from the extra row", async () => {
    h.rows = Array.from({ length: 11 }, (_, i) => ({ ...row, id: `job-${i}` }));
    const body = await (await call("city=sf-bay")).json();
    expect(body.jobs).toHaveLength(10);
    expect(body.hasNextPage).toBe(true);
  });

  it("carries the drawer's filters as one predicate each", async () => {
    await call("city=sf-bay&country=us&category=software&remote=true&internship=true&verified=true");
    const all = h.ors.join(" | ");
    // The chip is the stored category, the same predicate the feed uses. It used to be `category.ilike.%software%`
    // ORed with a title substring, which is the defect #1953 and #1964 removed from the feed.
    expect(all).toContain("category.in.(software");
    expect(all).not.toContain("title.ilike.%software%");
    expect(all).toContain("remote_scope.eq.worldwide");
    expect(all).toContain("job_type.eq.internship");
    expect(h.eqs).toContainEqual(["country_code", "US"]);
    expect(h.eqs).toContainEqual(["verified", true]);
  });

  it("answers a chip with its stored category, never with a title substring", async () => {
    await call("city=sf-bay&category=healthcare");
    const all = h.ors.join(" | ");
    expect(all).toContain("category.in.(healthcare");
    // The word "health" is what made "Policy Design Lead, Health" answer the healthcare chip on the feed.
    expect(all).not.toContain("title.ilike.%health%");
  });

  it("keeps a chip that has no stored value populated by phrase, exactly as the feed does", async () => {
    await call("city=sf-bay&category=cyber-security");
    const all = h.ors.join(" | ");
    // 22 Dec 2026: the per-hint title branches are folded into one alternation, so the chip's phrases arrive as
    // `title.imatch.(security|cyber)` rather than one `title.ilike.%security%` per hint. Assert the clause the builder
    // emits, and separately assert the hint is still in it: a collapse that dropped a term would satisfy a spelling
    // check that only compared the string with itself.
    expect(all).toContain("title.imatch.(security|cyber)");
    const alternation = /title\.imatch\.\(([^)]*)\)/.exec(all)?.[1] ?? "";
    expect(alternation.split("|")).toEqual(expect.arrayContaining(["security", "cyber"]));
    expect(all).not.toContain("category.ilike.%cyber-security%");
  });

  it("refuses an unknown city without touching the database", async () => {
    const res = await call("city=Atlantis");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("UNKNOWN_CITY");
    expect(typeof body.error).toBe("string");
    expect(body).not.toHaveProperty("jobs");
    expect(h.table).toBe("");
  });

  it("answers a failed read with an error body, never a payload a client could render as a feed", async () => {
    h.error = { message: "boom" };
    const res = await call("city=sf-bay");
    expect(res.status).toBe(503);
    const body = await res.json();
    // docs/error-shape.md: an error body is { error } plus sanctioned extras. No jobs key.
    expect(typeof body.error).toBe("string");
    expect(body.error.length).toBeGreaterThan(0);
    expect(body).not.toHaveProperty("jobs");
    expect(body).not.toHaveProperty("degraded");
  });
});

// 28 Dec 2026. The rows this route serves are shaped by the viewer, so a failed entitlement read used to answer a paying
// reader the masked shape - the same wrong statement the per-job detail page was making ("Details are locked" over their
// own paid data). A read that did not answer is not a verdict: it is the retryable answer, with the sentence the per-job
// route already uses for the same fact.
describe("a failed entitlement read is not a verdict about the viewer", () => {
  it("answers the retryable 503 instead of the masked shape", async () => {
    h.planUnknown = true;
    try {
      // A token, because the viewer block only runs for a signed-in request: a guest has no plan to check.
      const res = await call("city=sf-bay", "tok-reader");
      expect(res.status, "a failed read answered a payload shaped as if the reader were not paid").toBe(503);
      const body = await res.json();
      expect(String(body.error ?? ""), "the sentence does not say the check failed").toContain("could not check your plan");
      expect(body).not.toHaveProperty("jobs");
    } finally {
      h.planUnknown = false;
    }
  });

  it("and a read that answered 'not paid' still serves the masked rows, unchanged", async () => {
    h.isPro = false;
    const res = await call("city=sf-bay");
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveProperty("jobs");
  });
});
