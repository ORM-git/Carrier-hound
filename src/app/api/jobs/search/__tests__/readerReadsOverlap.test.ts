// The pause switch, the token check and the reader's own reads run together (1 Jan 2027).
//
// They ran one after the other: the switch before everything, the token next, and the reads last because they needed an
// id. None of them needs another's answer, and the token names an id, so they now start together. That means a read can
// start for an id nobody has checked yet. What these cells hold is that the claim decides nothing: whatever the token
// says, what is served, logged and cached is what the verified answer alone would give. And the switch still comes
// before every jobs query.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

const PRO = "11111111-1111-4111-8111-111111111111";
const VICTIM = "22222222-2222-4222-8222-222222222222";

type Gate = { promise: Promise<void>; release: () => void };
const gate = (): Gate => {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
};

const state = vi.hoisted(() => ({
  // token -> the id getUser answers; absent = refused.
  verified: {} as Record<string, string>,
  authCalls: 0,
  authGate: null as null | { promise: Promise<void> },
  reads: [] as Array<{ table: string; userId: unknown }>,
  prefsThrows: false,
  jobsReads: 0,
  paused: false,
  knownPaused: null as null | boolean,
  flagGate: null as null | { promise: Promise<void> },
  limitAllowed: true,
  tables: {} as Record<string, any[]>,
}));
const store = vi.hoisted(() => ({
  map: new Map<string, string>(),
  sets: [] as string[],
}));

const READER_TABLES = ["subscriptions", "user_preferences", "onboarding_resume_profiles", "candidate_profiles"];

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    if (table === "jobs" || table === "jobs_public") state.jobsReads += 1;
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) =>
        filters.every(([c, v]) => (Array.isArray(v) ? v.includes(r[c]) : !(c in r) || r[c] === v)));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => {
          filters.push([c, v]);
          if (c === "user_id") state.reads.push({ table, userId: v });
          return b;
        };
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => {
          if (table === "user_preferences" && state.prefsThrows) throw new Error("preferences read failed");
          return { data: run().data[0] ?? null, error: null };
        };
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async (token: string) => {
        state.authCalls += 1;
        if (state.authGate) await state.authGate.promise;
        const id = state.verified[token];
        return id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { message: "invalid", status: 403 } };
      },
    },
    from,
    rpc: async () => ({ data: null, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@/lib/cache/redis", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cache/redis")>();
  const adapter = {
    isEnabled: () => true,
    get: async (k: string) => store.map.get(k) ?? null,
    set: async (k: string, v: string) => {
      store.sets.push(k);
      store.map.set(k, v);
      return true;
    },
    del: async (k: string) => store.map.delete(k),
    incr: async () => 1,
    runScript: async () => null,
  };
  return { ...actual, getRedis: () => adapter };
});

vi.mock("@/lib/flags/flagOverrides", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/flags/flagOverrides")>();
  return {
    ...actual,
    runtimeFlagKnown: () => state.knownPaused,
    runtimeFlagOn: async () => {
      if (state.flagGate) await state.flagGate.promise;
      return state.paused;
    },
  };
});
vi.mock("@/lib/ai/serviceHandler", async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, checkRateLimit: () => ({ allowed: state.limitAllowed, retryAfter: 7, currentCount: 1 }) };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const tokenFor = (sub: string, { exp = Math.floor(Date.now() / 1000) + 3600, sig = "sig" } = {}) =>
  `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub, exp })}.${sig}`;

const JOB = {
  id: "66666666-6666-4666-8666-666666666666", title: "Senior React Engineer", company: "Acme Corp", location: "Bengaluru, India",
  category: "engineering", remote: false, country_code: "IN", country: "India", job_type: "full-time", verified: true,
  posted_at: "2026-12-01T00:00:00.000Z", created_at: "2026-12-01T00:00:00.000Z", first_seen_at: "2026-12-01T00:00:00.000Z",
  salary_min: 120000, salary_max: 150000, currency: "INR", salary_period: "year", top_keywords: [], company_id: "co_1",
  status: "active", is_active: true, description: "", skills: ["React", "TypeScript"], apply_url: "https://acme.invalid/apply",
  companies: { name: "Acme Corp", logo_url: null, domain: "acme.invalid" },
};
const prefsOf = (user_id: string) => ({
  user_id, locations: ["India"], eligibility_filter: true, salary_currency: "INR", country_code: "IN", roles: ["react engineer"],
  experience_level: "senior", remote_preference: "any", employment_types: ["full-time"], categories: ["engineering"], min_salary: 100000,
});
const resumeOf = (user_id: string) => ({
  user_id, parse_status: "parsed", source_storage_path: "p/1", onboarding_resume_uploads: { storage_path: "p/1" },
  profile: { jobTitles: ["React Engineer"], skills: ["React", "TypeScript"], yearsOfExperience: 6, education: [], location: null, preferredRoles: [] },
});

let search: (r: Request) => Promise<Response>;
let logged: string[] = [];
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
  Object.assign(state, {
    verified: {}, authCalls: 0, authGate: null, reads: [], prefsThrows: false,
    jobsReads: 0, paused: false, knownPaused: null, flagGate: null, limitAllowed: true,
    tables: {
      jobs: [{ ...JOB }], jobs_public: [{ ...JOB }],
      subscriptions: [PRO, VICTIM].map((user_id) => ({ user_id, status: "active", plan_id: "monthly" })),
      user_preferences: [prefsOf(PRO), prefsOf(VICTIM)],
      onboarding_resume_profiles: [resumeOf(PRO), resumeOf(VICTIM)],
      candidate_profiles: [],
    },
  });
  store.map.clear();
  store.sets.length = 0;
  logged = [];
  unhandled.length = 0;
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(JSON.stringify(args)); });
  }
  process.on("unhandledRejection", onUnhandled);
});
afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
  vi.restoreAllMocks();
  delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
});

const request = (token?: string) =>
  new Request("http://localhost/api/jobs/search?pageSize=2", token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
const tick = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));
const readerReads = (id: string) => state.reads.filter((r) => READER_TABLES.includes(r.table) && r.userId === id).length;
const leaksOf = (id: string) => [...logged, ...store.sets, ...store.map.keys(), ...store.map.values()].filter((s) => s.includes(id));

describe("the token check and the reader's reads overlap", () => {
  it("the reads are already issued while the token check is still open", async () => {
    const token = tokenFor(PRO);
    state.verified[token] = PRO;
    const hold = gate();
    state.authGate = hold;
    const pending = search(request(token));
    await tick();
    const issued = READER_TABLES.filter((t) => state.reads.some((r) => r.table === t && r.userId === PRO));
    hold.release();
    await pending;
    expect(issued).toEqual(READER_TABLES);
  });

  it("nothing is answered before the token check settles", async () => {
    const token = tokenFor(PRO);
    state.verified[token] = PRO;
    const hold = gate();
    state.authGate = hold;
    let answered = false;
    const pending = search(request(token)).then((r) => { answered = true; return r; });
    await tick(60);
    expect(answered).toBe(false);
    hold.release();
    expect((await (await pending).json()).isPro).toBe(true);
  });

  it("the overlapped answer is the one-after-another answer", async () => {
    // An opaque token names nobody, so it takes the old order: check first, then read.
    state.verified["opaque"] = PRO;
    const serial = await (await search(request("opaque"))).json();
    store.map.clear();
    const token = tokenFor(PRO);
    state.verified[token] = PRO;
    const overlapped = await (await search(request(token))).json();
    expect(serial.jobs[0].matchScore).toEqual(expect.any(Number));
    expect(overlapped).toEqual(serial);
  });
});

describe("a token the check does not accept gets nothing from the early reads", () => {
  it("forged: the guest's answer, no cache entry, and no log line about the reader it named", async () => {
    const guest = await (await search(request())).json();
    // What a refused token is answered when no early read can run, so this is compared with today's answer too.
    const refusedToday = await (await search(request("opaque-refused"))).json();
    logged = [];
    const res = await search(request(tokenFor(VICTIM, { sig: "forged" })));
    const body = await res.json();
    await tick();
    expect(readerReads(VICTIM), "the cell must exercise the early reads").toBeGreaterThan(0);
    expect(body).toEqual(refusedToday);
    expect(body.jobs).toEqual(guest.jobs);
    expect(store.sets).toEqual([]);
    expect(leaksOf(VICTIM)).toEqual([]);
  });

  it("forged, with the named reader already cached: still the guest's answer", async () => {
    const real = tokenFor(VICTIM);
    state.verified[real] = VICTIM;
    expect((await (await search(request(real))).json()).isPro).toBe(true);
    const before = new Map(store.map);
    const refusedToday = await (await search(request("opaque-refused"))).json();
    const body = await (await search(request(tokenFor(VICTIM, { sig: "forged" })))).json();
    expect(body).toEqual(refusedToday);
    expect(store.map).toEqual(before);
  });

  it("expired: no early read and no token check, as today", async () => {
    await search(request(tokenFor(VICTIM, { exp: Math.floor(Date.now() / 1000) - 3600 })));
    expect(state.authCalls).toBe(0);
    expect(readerReads(VICTIM)).toBe(0);
  });

  it("mismatched: the verified reader is served and cached, never the one the token named", async () => {
    state.tables.subscriptions = [{ user_id: VICTIM, status: "active", plan_id: "monthly" }];
    const token = tokenFor(VICTIM);
    state.verified[token] = PRO;
    const body = await (await search(request(token))).json();
    expect(body.isPro).toBe(false);
    expect(store.sets.length).toBeGreaterThan(0);
    expect(store.sets.every((k) => k.includes(PRO))).toBe(true);
    expect(leaksOf(VICTIM)).toEqual([]);
  });

  it("an early read that throws for a refused token is not an unhandled rejection", async () => {
    state.prefsThrows = true;
    const res = await search(request(tokenFor(VICTIM, { sig: "forged" })));
    await tick();
    expect(res.status).toBe(200);
    expect(unhandled).toEqual([]);
  });
});

describe("the pause switch", () => {
  it("is read beside the token check and the reader's reads, and no jobs query starts before it answers", async () => {
    const token = tokenFor(PRO);
    state.verified[token] = PRO;
    const hold = gate();
    state.flagGate = hold;
    const pending = search(request(token));
    await tick();
    expect(state.authCalls).toBe(1);
    expect(readerReads(PRO)).toBe(READER_TABLES.length);
    expect(state.jobsReads).toBe(0);
    hold.release();
    expect((await pending).status).toBe(200);
    expect(state.authCalls, "the handler must use the check already made, not make its own").toBe(1);
    expect(readerReads(PRO)).toBe(READER_TABLES.length);
    expect(state.jobsReads).toBeGreaterThan(0);
  });

  it("on: 503, no jobs query, nothing cached", async () => {
    state.paused = true;
    const token = tokenFor(PRO);
    state.verified[token] = PRO;
    const res = await search(request(token));
    await tick();
    expect(res.status).toBe(503);
    expect(state.jobsReads).toBe(0);
    expect(store.sets).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("already known to be on: nothing is started at all", async () => {
    state.paused = true;
    state.knownPaused = true;
    await search(request(tokenFor(PRO)));
    await tick();
    expect(state.authCalls).toBe(0);
    expect(state.reads).toEqual([]);
  });
});

describe("a caller over the rate limit", () => {
  it("starts no token check and no read", async () => {
    state.limitAllowed = false;
    const res = await search(request(tokenFor(PRO)));
    await tick();
    expect(res.status).toBe(429);
    expect(state.authCalls).toBe(0);
    expect(state.reads).toEqual([]);
  });
});
