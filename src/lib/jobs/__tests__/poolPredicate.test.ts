// Owner 11 Dec: the signed-in feed's client-side pool fetched the newest 1,000 active jobs GLOBALLY and
// filtered them in the browser, so the Country and Job type chips were decoration. The pool now carries
// both clauses. This suite is the one that makes that a fix rather than a claim: delete either clause and
// it goes red.
//
// The fake supabase below is a PostgREST stand-in, not a recorder: it evaluates the clauses the code hands
// it, so a row the query would not have returned cannot appear in the result. A recorder that ignored the
// clauses would pass with or without them.
import { afterEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const splitTop = (expr: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of expr) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
};

const like = (value: unknown, pattern: string) => {
  const v = String(value ?? "").toLowerCase();
  const p = pattern.toLowerCase().replace(/%/g, "\u0000");
  const re = new RegExp("^" + p.split("\u0000").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
  return re.test(v);
};

/**
 * PostgREST `imatch`/`match` (`~*`/`~`): a POSIX regex, evaluated here as a JS one. The prefilter emits its terms as
 * one double-quoted alternation (`title.imatch."(software|developer|...)"`), so the surrounding quotes come off
 * before compiling, and Postgres word boundaries (`\y`) become JS ones. Without this the fake throws on the clause
 * the route now sends, the service answers no rows, and the equivalence assertions fail for a reason that has
 * nothing to do with the predicate - which is exactly the kind of test gap that lets a filter stop filtering.
 */
const imatch = (value: unknown, pattern: string, caseInsensitive: boolean) => {
  const raw = pattern.length > 1 && pattern.startsWith('"') && pattern.endsWith('"') ? pattern.slice(1, -1) : pattern;
  return new RegExp(raw.replace(/\\y/g, "\\b"), caseInsensitive ? "i" : "").test(String(value ?? ""));
};

/** One PostgREST predicate: `col.op.value`, `and(...)`, `or(...)`. */
function matches(row: Row, clause: string): boolean {
  const c = clause.trim();
  if (!c) return true;
  // A bare top-level list is an OR list: that is what .or() takes.
  const list = splitTop(c);
  if (list.length > 1) return list.some((p) => matches(row, p));
  if (c.startsWith("and(")) return splitTop(c.slice(4, -1)).every((p) => matches(row, p));
  if (c.startsWith("or(")) return splitTop(c.slice(3, -1)).some((p) => matches(row, p));
  const inList = /^([a-z0-9_]+)\.in\.\((.*)\)$/i.exec(c);
  if (inList) {
    const value = String(row[inList[1]] ?? "");
    return inList[2].split(",").map((s) => s.trim()).includes(value);
  }
  const m = /^([a-z0-9_]+)\.(eq|neq|ilike|not\.ilike|imatch|match|not\.imatch|not\.match|is)\.(.*)$/i.exec(c);
  if (!m) throw new Error(`fake PostgREST cannot evaluate clause: ${c}`);
  const [, col, op, raw] = m;
  const value = row[col];
  if (op === "eq") return String(value ?? "") === raw;
  if (op === "neq") return String(value ?? "") !== raw;
  if (op === "is") return raw === "null" ? value === null || value === undefined : String(value) === raw;
  if (op === "ilike") return like(value, raw);
  if (op.toLowerCase() === "not.ilike") return !like(value, raw);
  if (op.toLowerCase() === "imatch") return imatch(value, raw, true);
  if (op.toLowerCase() === "match") return imatch(value, raw, false);
  if (op.toLowerCase() === "not.imatch") return !imatch(value, raw, true);
  if (op.toLowerCase() === "not.match") return !imatch(value, raw, false);
  throw new Error(`fake PostgREST cannot evaluate operator: ${op}`);
}

/** Every .or()/.eq()/... call the service makes, in order, plus the rows the fake server would return. */
function fakeSupabase(rows: Row[]) {
  const calls: Array<{ method: string; args: any[] }> = [];
  const record = (method: string) => (...args: any[]) => {
    calls.push({ method, args });
    return builder;
  };
  const builder: any = {
    from: record("from"),
    select: record("select"),
    eq: record("eq"),
    in: record("in"),
    ilike: record("ilike"),
    is: record("is"),
    not: record("not"),
    or: record("or"),
    order: record("order"),
    range: record("range"),
    limit: record("limit"),
    then: (resolve: any, reject: any) => {
      try {
        const data = rows.filter((r) =>
          calls.every(({ method, args }) => {
            if (method === "eq") return matches(r, `${args[0]}.eq.${args[1]}`);
            if (method === "in") return matches(r, `${args[0]}.in.(${(args[1] || []).join(",")})`);
            if (method === "ilike") return matches(r, `${args[0]}.ilike.${args[1]}`);
            if (method === "or") return matches(r, args[0]);
            return true;
          })
        );
        return Promise.resolve({ data, error: null, count: data.length }).then(resolve, reject);
      } catch (e) {
        return Promise.reject(e).then(resolve, reject);
      }
    },
  };
  const client = {
    from: (table: string) => {
      calls.push({ method: "from", args: [table] });
      return builder;
    },
    auth: { getSession: async () => ({ data: { session: null } }) },
  };
  return { client, calls };
}

const jobRow = (over: Row): Row => ({
  id: "x",
  title: "Senior Software Engineer",
  company: "Fixture Co",
  location: "Remote",
  remote: true,
  remote_scope: "worldwide",
  remote_eligibility: "worldwide",
  job_type: "full-time",
  country: "India",
  country_code: "IN",
  category: "software",
  posted_at: "2026-12-10T00:00:00Z",
  created_at: "2026-12-10T00:00:00Z",
  first_seen_at: "2026-12-10T00:00:00Z",
  is_active: true,
  status: "active",
  source_type: null,
  salary_min: null,
  salary_max: null,
  ...over,
});

const INDIA = jobRow({ id: "in-1" });
// Remote-anywhere, so the ranking gate keeps it for any reader: this row is dropped ONLY by the country
// clause. That is what makes the "never returns a foreign row" assertion able to fail.
const USA = jobRow({ id: "us-1", country: "United States", country_code: "US" });

const preferences = {
  roles: ["software engineer"],
  experienceLevel: "senior",
  countryCode: "IN",
  country: "India",
  employmentTypes: ["full-time"],
} as any;

let calls: Array<{ method: string; args: any[] }> = [];
// ONE fake for the whole test, built on the first createClient() and reused after that (keeper, 19 Dec). The service
// reaches for a client more than once - the pool read, then the session read on the feed path - and a factory that
// built a fresh fake each time reassigned `calls` to the new, empty recorder while the query's clauses had been
// recorded on the old one. The assertions then read an empty list and failed about the predicate, which was right all
// along. A recorder that silently swaps itself is the same class of gap as a test that stays green under its own
// mutation.
let fake: ReturnType<typeof fakeSupabase> | null = null;

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    if (!fake) fake = fakeSupabase([INDIA, USA]);
    calls = fake.calls;
    return fake.client;
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  calls = [];
  fake = null;
});

const runPool = async (over: Record<string, unknown> = {}) => {
  const { getLiveJobs } = await import("@/lib/jobs/service");
  // No window and no baseUrl: this is the client-side pool branch, the one the signed-in page falls back to.
  return getLiveJobs({ sortBy: "match", preferences, ...over } as any);
};

const orClauses = () => calls.filter((c) => c.method === "or").map((c) => String(c.args[0]));

describe("the client-side pool carries the reader's country and job type", () => {
  it("asks the pool for the saved country and job type", async () => {
    const res = await runPool();
    expect(res.jobs.length).toBeGreaterThan(0);
    const ors = orClauses().join(" | ");
    expect(ors).toContain("country_code.eq.IN");
    expect(ors).toContain("job_type.eq.full-time");
  });

  it("never returns a job for another country", async () => {
    const res = await runPool();
    const ids = res.jobs.map((j) => j.id);
    expect(ids).toContain("in-1");
    expect(ids).not.toContain("us-1");
  });

  it("an explicit country on screen still wins over the saved one", async () => {
    const res = await runPool({ countryCode: "US" });
    // The query asks for US, not the saved IN. (The ranking gate below it still scores against the reader's
    // saved country, so a US on-site row is not served to an IN reader - that is a different gate, tested
    // elsewhere; this one is about what the pool asks the database for.)
    expect(orClauses().join(" | ")).toContain("country_code.eq.US");
    expect(res.jobs.map((j) => j.id)).not.toContain("in-1");
  });

  it("reads the country rule the caller passes, not this bundle's process.env", async () => {
    // Inside a "use client" bundle process.env cannot see a deployment flag, so the page passes the server's
    // answer down. With the flag off here and the server saying on, the pool must go strict (country_code
    // plus the remote-anywhere sentinel), which is what keeps it and the route from diverging.
    const prev = process.env.CM_COUNTRY_EQUALITY_ONLY;
    delete process.env.CM_COUNTRY_EQUALITY_ONLY;
    try {
      await runPool({ countryEqualityOnly: true });
      expect(orClauses().join(" | ")).toContain("country_code.in.(IN,XX)");
    } finally {
      if (prev !== undefined) process.env.CM_COUNTRY_EQUALITY_ONLY = prev;
    }
  });

  it("an explicit clear (countryCode=all) means no country clause at all", async () => {
    const res = await runPool({ countryCode: "all" });
    // No country clause at all: the saved IN must not come back in its place.
    expect(orClauses().join(" | ")).not.toContain("country_code");
    expect(res.jobs.map((j) => j.id)).toContain("in-1");
  });
});

describe("a dismissed saved Work model stops being used, ranking included", () => {
  const recommendedUrl = async (over: Record<string, unknown>) => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: any) => {
      seen.push(String(u));
      return new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 });
    }));
    const { getLiveJobs } = await import("@/lib/jobs/service");
    await getLiveJobs({ baseUrl: "http://t", sortBy: "match", preferences: { ...preferences, remotePreference: "remote" }, ...over } as any);
    vi.unstubAllGlobals();
    return seen[0] || "";
  };

  it("sends the saved remote preference while the chip is still on", async () => {
    expect(await recommendedUrl({})).toContain("remotePreference=remote");
  });

  it("stops sending it once the reader removes the chip (workModel=all)", async () => {
    const url = await recommendedUrl({ workModel: "all" });
    expect(url).not.toContain("remotePreference=");
  });

  // QA, 11 Dec: disabling isExplicitClear left every suite green, which means the rule that fixes the
  // two-card end-of-list could be deleted next month and nothing would notice. This is that test.
  it("applies no work-model clause and drops the saved work model when the reader sends workModel=all", async () => {
    const url = await recommendedUrl({ workModel: "all" });
    const params = new URL(url, "http://t").searchParams;
    // The clear itself travels: without it the route falls back to the saved row (row 215).
    expect(params.get("workModel")).toBe("all");
    // No work-model clause of any spelling, and the saved remote preference does not ride along in its place.
    expect(params.get("workModel")).not.toBe("remote");
    expect(params.get("workModel")).not.toBe("hybrid");
    expect(params.get("remotePreference")).toBeNull();
    // The reader's other saved values are untouched: this is one clear, not a blanket reset.
    expect(params.get("employmentTypes")).toBe("full-time");
  });
});
