/**
 * Rows 37, 38, 39: what users see about where a job came from and when it appeared is true.
 * Runtime behaviour found wrong is PINNED here (not fixed) and listed as an owner question.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { applyDestinationLabel, classifyApplyDestination, UNVERIFIED_APPLY_LABEL } from "@/lib/jobs/applyDestination";
import { __resetRetainedCountForTests, countRetainedJobsToday } from "@/lib/api/retainedJobsToday";
import { NEW_TODAY_FLAG, newTodayField } from "@/lib/api/newTodayFirstSeen";
import { getFlagDefinition } from "@/lib/flags/flags";

vi.setConfig({ testTimeout: 30000 });
const read = (p: string) => readFileSync(p, "utf8");

// ---------------------------------------------------------------- row 37
describe("row 37: destination matrix (the label never implies a source that was not verified)", () => {
  // [case, url, kind, label]. Tokens "able" (greenhouse) and "activecampaign" (lever) are in data/ats-company-registry.json.
  const M: Array<[string, string | null, string, string]> = [
    ["provider host, registered token", "https://boards.greenhouse.io/able/jobs/123", "employer_board", "Registered ATS link"],
    ["provider host (new greenhouse host), registered token", "https://job-boards.greenhouse.io/able/jobs/9", "employer_board", "Registered ATS link"],
    ["provider host, lever token", "https://jobs.lever.co/activecampaign/abc", "employer_board", "Registered ATS link"],
    ["provider host, unregistered token", "https://boards.greenhouse.io/not-a-real-co-xyz/jobs/1", "unknown", UNVERIFIED_APPLY_LABEL],
    ["provider host, tracking params kept", "https://boards.greenhouse.io/able/jobs/1?gh_src=linkedin", "employer_board", "Registered ATS link"],
    ["employer host (own careers site)", "https://careers.acme.com/jobs/1", "unknown", UNVERIFIED_APPLY_LABEL],
    ["employer apex host", "https://acme.com/careers/eng", "unknown", UNVERIFIED_APPLY_LABEL],
    ["aggregator host", "https://www.linkedin.com/jobs/view/1", "aggregator_platform", "Aggregator link"],
    ["aggregator redirect wrapping an ATS URL", "https://www.adzuna.in/land/ad/1?r=https%3A%2F%2Fboards.greenhouse.io%2Fable", "aggregator_platform", "Aggregator link"],
    ["tracking redirect host", "https://click.appcast.io/track/abc?url=https://boards.greenhouse.io/able", "unknown", UNVERIFIED_APPLY_LABEL],
    ["lookalike suffix", "https://boards.greenhouse.io.evil.example/able/jobs/1", "unknown", UNVERIFIED_APPLY_LABEL],
    ["lookalike prefix", "https://notlinkedin.com/jobs/1", "unknown", UNVERIFIED_APPLY_LABEL],
    ["credentials in URL", "https://user:pw@boards.greenhouse.io/able/jobs/1", "unknown", UNVERIFIED_APPLY_LABEL],
    ["non-http scheme", "javascript:alert(1)", "unknown", UNVERIFIED_APPLY_LABEL],
    ["unknown host", "https://jobs.example.org/1", "unknown", UNVERIFIED_APPLY_LABEL],
    ["empty", "", "unknown", UNVERIFIED_APPLY_LABEL],
    ["null", null, "unknown", UNVERIFIED_APPLY_LABEL],
  ];
  for (const [name, url, kind, label] of M) {
    it(name, () => {
      expect(classifyApplyDestination(url).kind).toBe(kind);
      expect(applyDestinationLabel(url)).toBe(label);
    });
  }
  it("the job's source field is not an input: same URL, same answer whatever the source", () => {
    // Arity is the mechanism, not the proof: the call that passes a source-shaped second argument is the behaviour,
    // and it must answer exactly what the one-argument call answers (28 Dec).
    const url = "https://boards.greenhouse.io/able/jobs/123";
    const plain = classifyApplyDestination(url);
    const withSource = (classifyApplyDestination as any)(url, { source: "rss", source_type: "rss" });
    expect(withSource).toEqual(plain);
    expect(plain.kind).toBe("employer_board");
    expect(classifyApplyDestination.length).toBe(1);
  });
  it("card and detail hide the unverified label (never rendered), as #1122 made them", () => {
    expect(read("src/components/jobs/JobCardContent.tsx")).toContain("const showDestinationLabel = destinationLabel !== UNVERIFIED_APPLY_LABEL;");
    expect(read("src/components/jobs/JobDetailView.tsx")).toContain("applyDestinationLabel(job.applyUrl) !== UNVERIFIED_APPLY_LABEL");
  });
});

describe("row 37 PINNED (owner question Q1): 'Source Feed' card label from directSource is not proof of a verified source", () => {
  it("the source label is driven by directSource wherever it is rendered", () => {
    // 14 Dec: the card's score panel lost this label when it became the ring and the band, and the label moved to the
    // Why-this-job panel with the owner's wording ("Direct Feed" / "Active Feed"). The point this row pins is unchanged
    // - the label is directSource's, and directSource is not proof of a verified source - so the assertion follows the
    // label rather than the file it used to live in.
    expect(read("src/components/jobs/JobCardContent.tsx")).not.toContain('"Source Feed"');
    expect(read("src/components/dashboard/WhyMatchPanel.tsx")).toContain('job.directSource ? "Direct Feed" : "Active Feed"');
  });
  it("Pro paths default an unknown verified to true; top10 uses 'has an apply_url'; Free paths use Boolean(verified)", () => {
    expect(read("src/app/api/jobs/search/route.ts")).toContain("directSource: Boolean(row.verified ?? true),");
    expect(read("src/app/api/jobs/recommended/route.ts")).toContain("directSource: Boolean(row.verified ?? true),");
    expect(read("src/lib/jobs/service.ts")).toContain("directSource: Boolean(job.verified ?? true),");
    expect(read("src/app/api/jobs/top10/route.ts")).toContain("directSource: Boolean(row.apply_url),");
    expect(read("src/app/api/jobs/search/route.ts")).toContain("directSource: Boolean(row.verified),");
  });
});

// ---------------------------------------------------------------- row 38
const PY_DB_COLUMNS = Array.from(/db_columns = \{([\s\S]*?)\}/.exec(read("scripts/scraper/engine.py"))![1].matchAll(/"([a-z_]+)"/g), (m) => m[1]);
const TS_ROW_BLOCK = /const jobsPayload = batchChunk\.map\(\(j\) => \{([\s\S]*?)return row;/.exec(read("scripts/ingest.ts"))![1];

describe("row 38: first_seen_at is set once by the database, never by a writer", () => {
  it("DDL: first_seen_at timestamptz DEFAULT now() NOT NULL", () => {
    expect(read("supabase/migrations/20261116b_ten_million_system_design_schema.sql")).toMatch(/first_seen_at\s+timestamptz DEFAULT now\(\) NOT NULL/);
  });
  it("neither ingestion path writes first_seen_at; both refresh last_seen_at", () => {
    expect(PY_DB_COLUMNS.length).toBeGreaterThan(20);
    expect(PY_DB_COLUMNS).not.toContain("first_seen_at");
    expect(PY_DB_COLUMNS).toContain("last_seen_at");
    expect(TS_ROW_BLOCK).not.toMatch(/first_seen_at/);
    // The instant is taken once per batch (`const seenAt`) so last_seen_at and expires_at cannot disagree;
    // what row 38 asserts is unchanged: the block refreshes last_seen_at and never writes first_seen_at.
    expect(TS_ROW_BLOCK).toContain("last_seen_at: seenAt,");
    expect(read("scripts/ingest.ts")).toContain(".upsert(typed, { onConflict: 'source,source_job_id' })");
  });

  let db: PGlite | undefined;
  afterEach(async () => { await db?.close(); db = undefined; });
  const setup = async () => {
    db = new PGlite();
    await db.exec(`create table public.jobs (
      id uuid primary key default gen_random_uuid(), source text not null, source_job_id text not null, title text not null,
      first_seen_at timestamptz default now() not null, last_seen_at timestamptz default now(),
      unique (source, source_job_id));`);
    return db;
  };
  // The TS writer's upsert: PostgREST ON CONFLICT DO UPDATE sets only the payload columns.
  const upsert = (d: PGlite, title: string, seen: string) => d.query(
    `insert into public.jobs (source, source_job_id, title, last_seen_at) values ('greenhouse', '1', $1, $2)
     on conflict (source, source_job_id) do update set title = excluded.title, last_seen_at = excluded.last_seen_at`, [title, seen]);
  const newToday = async (d: PGlite, start: string, end: string) =>
    (await d.query<{ n: number }>("select count(*)::int n from public.jobs where first_seen_at >= $1 and first_seen_at < $2", [start, end])).rows[0].n;

  it("a re-fetch and an edit keep first_seen_at; the edited job is not counted as new on a later day", async () => {
    const d = await setup();
    await upsert(d, "Engineer", "2026-12-01T05:00:00Z");
    await d.query("update public.jobs set first_seen_at = '2026-12-01T05:00:00Z'"); // pin the insert instant for the test
    await upsert(d, "Engineer", "2026-12-04T03:00:00Z");      // re-fetch
    await upsert(d, "Senior Engineer", "2026-12-04T04:00:00Z"); // edit
    const r = (await d.query<any>("select first_seen_at, last_seen_at, title from public.jobs")).rows;
    expect(r).toHaveLength(1);
    expect(new Date(r[0].first_seen_at).toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(new Date(r[0].last_seen_at).toISOString()).toBe("2026-12-04T04:00:00.000Z");
    expect(r[0].title).toBe("Senior Engineer");
    expect(await newToday(d, "2026-12-03T18:30:00Z", "2026-12-04T18:30:00Z")).toBe(0); // IST 4 Dec
    expect(await newToday(d, "2026-11-30T18:30:00Z", "2026-12-01T18:30:00Z")).toBe(1); // IST 1 Dec
  });

  it("PINNED (owner question Q2): cleanup hard-deletes rows, so a job that returns later gets a NEW first_seen_at and counts as new", async () => {
    expect(read("scripts/cleanup.ts")).toContain("await supabase.from('jobs').delete().in('id', chunk);");
    const d = await setup();
    await upsert(d, "Engineer", "2026-12-01T05:00:00Z");
    await d.query("update public.jobs set first_seen_at = '2026-12-01T05:00:00Z'");
    await d.query("delete from public.jobs");
    await upsert(d, "Engineer", "2026-12-04T03:00:00Z");
    const first = (await d.query<any>("select first_seen_at from public.jobs")).rows[0].first_seen_at;
    expect(new Date(first).getTime()).toBeGreaterThan(Date.parse("2026-12-01T05:00:00Z"));
  });
});

// ---------------------------------------------------------------- row 39
function fakeSupabase(result: { count: number | null; error?: unknown } | "throw", seen: string[] = []) {
  const q: any = {
    select: () => q,
    gte: (col: string) => { seen.push(col); return q; },
    lt: () => q,
    then: (ok: any, bad: any) => (result === "throw" ? Promise.reject(new Error("db down")) : Promise.resolve({ count: result.count, error: result.error ?? null })).then(ok, bad),
  };
  return { from: () => q };
}

describe("row 39: newToday from first_seen_at, behind NEW_TODAY_FIRST_SEEN_ENABLED", () => {
  afterEach(() => __resetRetainedCountForTests());
  const ON = { [NEW_TODAY_FLAG]: "true" };
  const now = new Date("2026-12-04T06:00:00Z");

  it("flag registered server-side, default OFF", () => {
    expect(getFlagDefinition(NEW_TODAY_FLAG)).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
  });

  it("OFF: {} for unset/''/'TRUE'/'1', and no query is made (stats body + ETag unchanged)", async () => {
    for (const env of [{}, { [NEW_TODAY_FLAG]: "" }, { [NEW_TODAY_FLAG]: "TRUE" }, { [NEW_TODAY_FLAG]: "1" }]) {
      const seen: string[] = [];
      expect(await newTodayField(fakeSupabase({ count: 5 }, seen), env, now)).toEqual({});
      expect(seen).toEqual([]);
      expect(JSON.stringify({ jobsToday: 7, updatedAt: "x", ...(await newTodayField(null, env, now)) })).toBe(JSON.stringify({ jobsToday: 7, updatedAt: "x" }));
    }
  });

  it("ON: counts on first_seen_at (not created_at, not fetch counts) over the IST day", async () => {
    const seen: string[] = [];
    expect(await newTodayField(fakeSupabase({ count: 42 }, seen), ON, now)).toEqual({
      newToday: { basis: "first_seen_at", window: "ist_day", count: 42, status: "ok", asOf: now.toISOString() },
    });
    expect(seen).toEqual(["first_seen_at"]);
  });

  it("ON, missing data: error, null count or a throw is not_available with count null, never 0", async () => {
    for (const r of [{ count: null }, { count: 3, error: new Error("x") }, "throw" as const]) {
      __resetRetainedCountForTests();
      const out = (await newTodayField(fakeSupabase(r), ON, now)) as any;
      expect(out.newToday).toMatchObject({ count: null, status: "not_available" });
      expect(out.newToday.reason).toMatch(/\S/);
    }
  });

  it("the legacy created_at count is unchanged by default and not shared with the first_seen_at in-flight count", async () => {
    const seen: string[] = [];
    const sb = fakeSupabase({ count: 9 }, seen);
    const [a, b] = await Promise.all([countRetainedJobsToday(sb, now), countRetainedJobsToday(sb, now, "first_seen_at")]);
    expect(a.count).toBe(9);
    expect(b.count).toBe(9);
    expect(seen.sort()).toEqual(["created_at", "first_seen_at"]);
  });

  it("stats route spreads newTodayField into both bodies; jobsToday stays the created_at count", () => {
    const src = read("src/app/api/stats/route.ts");
    expect(src.match(/\.\.\.\(await newTodayField\(supabase\)\),/g)).toHaveLength(2);
    expect(src).toContain("const retained = await countRetainedJobsToday(supabase);");
  });

  it("does not use the seen-batch hook held in #972", () => {
    expect(read("src/lib/api/newTodayFirstSeen.ts")).not.toMatch(/seen.?batch/i);
  });
});
