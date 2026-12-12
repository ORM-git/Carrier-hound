import { describe, expect, it } from "vitest";
import { SECTION_SPECS, USER_ID_RE, buildJourney, missingColumnFrom, getUserDetail, redact, resolveJobViews, resolveResumePresence, tabOf } from "../userDetail";

const U = "079b959c-b049-4a50-bd5d-8451e1c94621";
const J1 = "11111111-1111-4111-8111-111111111111";

// Minimal supabase-like fake: tables map -> rows; supports eq / is / in / order / limit; unknown tables error.
function fakeAdmin(tables: Record<string, any[]>, opts: { failOrderOn?: string } = {}) {
  return {
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: "a@b.c", created_at: "2026-12-01T18:00:00Z", last_sign_in_at: "2026-12-02T10:00:00Z", app_metadata: { provider: "google" }, user_metadata: { full_name: "A B" } } }, error: null }) } },
    from(table: string) {
      const f: Array<(r: any) => boolean> = []; let ordered = false;
      const b: any = {
        select: () => b, eq: (c: string, v: unknown) => (f.push((r) => r[c] === v), b), is: (c: string, v: unknown) => (f.push((r) => r[c] === v), b),
        in: (c: string, v: unknown[]) => (f.push((r) => v.includes(r[c])), b), order: () => ((ordered = true), b),
        limit: async () => {
          if (!(table in tables)) return { data: null, error: { message: `relation ${table} does not exist` } };
          if (ordered && opts.failOrderOn === table) return { data: null, error: { message: "column does not exist" } };
          return { data: tables[table].filter((r) => f.every((p) => p(r))), error: null };
        },
        then: (res: any) => b.limit().then(res),
      };
      return b;
    },
  };
}

describe("admin resume presence (both doors)", () => {
  const ok = (rows: any[]) => ({ status: "ok" as const, count: rows.length, rows });
  const empty = { status: "unavailable" as const, count: 0, rows: [] as any[] };

  it("an account whose only resume came from onboarding is not shown as having no resume", () => {
    const presence = resolveResumePresence({
      candidateProfile: ok([]),
      onboardingResumeParse: ok([{ parse_status: "parsed", parse_source: "rules" }]),
      onboardingResume: ok([{ file_name: "cv.pdf" }]),
    });
    expect(presence).toEqual({ state: "confirmed", source: "onboarding_upload" });
  });

  it("a confirmed candidate profile wins, and an unreadable onboarding file is unconfirmed rather than none", () => {
    expect(
      resolveResumePresence({
        candidateProfile: ok([{ confirmed_at: "2026-11-20" }]),
        onboardingResumeParse: empty,
        onboardingResume: empty,
      })
    ).toEqual({ state: "confirmed", source: "candidate_profile" });
    expect(
      resolveResumePresence({
        candidateProfile: ok([]),
        onboardingResumeParse: ok([{ parse_status: "failed" }]),
        onboardingResume: ok([{ file_name: "scan.pdf" }]),
      })
    ).toEqual({ state: "unconfirmed", source: "onboarding_upload" });
    expect(
      resolveResumePresence({ candidateProfile: empty, onboardingResumeParse: empty, onboardingResume: empty })
    ).toEqual({ state: "none", source: null });
  });
});

describe("userDetail helpers", () => {
  it("validates uuids and derives tabs", () => {
    expect(USER_ID_RE.test(U)).toBe(true);
    expect(USER_ID_RE.test("1; drop table")).toBe(false);
    expect(tabOf("/jobs?id=abc")).toBe("jobs");
    expect(tabOf("/")).toBe("home");
    expect(tabOf("/Pricing#x")).toBe("pricing");
  });
  it("redacts resume bodies but keeps a character count", () => {
    const r = redact({ user_id: U, raw_resume_text: "hello", tailored_data: { a: 1 }, headline: "Dev", storage_path: "u/x.pdf" });
    expect(r).toEqual({ user_id: U, headline: "Dev" });
  });
});

describe("getUserDetail", () => {
  const tables = {
    user_preferences: [{ user_id: U, roles: ["Dev"] }],
    candidate_profiles: [{ user_id: U, headline: "Dev", raw_resume_text: "SECRET RESUME", experience_json: [{ co: "x" }] }],
    subscriptions: [{ user_id: U, status: "active" }],
    page_views: [
      { id: 1, user_id: U, path: "/jobs", ip_hash: "h1", user_agent: "ua", created_at: "2026-12-02T10:00:00Z" },
      { id: 2, user_id: U, path: `/jobs?id=${J1}`, ip_hash: "h1", user_agent: "ua", created_at: "2026-12-02T10:05:00Z" },
      { id: 3, user_id: null, path: "/", ip_hash: "h1", user_agent: "ua", created_at: "2026-12-01T18:00:00Z" },
      { id: 4, user_id: null, path: "/pricing", ip_hash: "h1", user_agent: "other-ua", created_at: "2026-12-01T18:01:00Z" },
      { id: 5, user_id: "someone-else", path: "/x", ip_hash: "h1", user_agent: "ua", created_at: "2026-12-01T18:02:00Z" },
    ],
    jobs: [{ id: J1, title: "Frontend Dev", company: "Acme" }],
  };
  it("returns sections, never raw resume text, and marks missing tables unavailable instead of throwing", async () => {
    const d = await getUserDetail(U, fakeAdmin(tables));
    expect(d.user?.email).toBe("a@b.c");
    expect(d.sections.preferences.rows[0].roles).toEqual(["Dev"]);
    expect(JSON.stringify(d)).not.toContain("SECRET RESUME");
    expect(d.sections.candidateProfile.rows[0]).toMatchObject({ headline: "Dev" });
    expect(d.sections.aiGenerations.status).toBe("unavailable");
    expect(d.sections.aiGenerations.error).toContain("ai_generations");
    expect(d.notStored.join(" ")).toContain("user_events migration");
  });
  it("falls back when the order column is missing", async () => {
    const d = await getUserDetail(U, fakeAdmin(tables, { failOrderOn: "subscriptions" }));
    expect(d.sections.subscription.status).toBe("ok");
    expect(d.sections.subscription.count).toBe(1);
  });
  it("journey is time ordered, labels probable rows, excludes other users and other devices", async () => {
    const d = await getUserDetail(U, fakeAdmin(tables));
    expect(d.journey.map((s) => [s.path, s.confidence])).toEqual([
      ["/", "probable_same_device"], ["/jobs", "certain"], [`/jobs?id=${J1}`, "certain"],
    ]);
    expect(d.journey[0].sessionGapMinutes).toBeNull();
    expect(d.journey[2].sessionGapMinutes).toBe(5);
  });
  it("job views resolve titles and companies", async () => {
    const d = await getUserDetail(U, fakeAdmin(tables));
    expect(d.jobViews).toEqual([{ at: "2026-12-02T10:05:00Z", path: `/jobs?id=${J1}`, jobId: J1, title: "Frontend Dev", company: "Acme" }]);
  });
  it("a user with no identified views has an empty journey, not an error", async () => {
    const j = await buildJourney(fakeAdmin(tables), []);
    expect(j).toEqual([]);
    expect(await resolveJobViews(fakeAdmin(tables), [])).toEqual([]);
  });
});

describe("generated text never reaches the admin", () => {
  it("planUsage never selects or returns response_payload; no section selects raw_resume_text or ai metadata", async () => {
    const plan = SECTION_SPECS.find((x) => x.key === "planUsage")!;
    expect(plan.columns).not.toContain("response_payload");
    expect(SECTION_SPECS.find((x) => x.key === "aiGenerations")!.columns).not.toContain("metadata");
    for (const sp of SECTION_SPECS) for (const bad of ["response_payload", "raw_resume_text", "tailored_data", "cover_letter_data"]) expect(sp.columns).not.toContain(bad);
    const tables = { plan_usage_events: [{ id: 1, user_id: U, kind: "x", created_at: "2026-12-02T10:00:00Z", response_payload: { resume: "GENERATED RESUME TEXT" } }] };
    const d = await getUserDetail(U, fakeAdmin(tables));
    expect(JSON.stringify(d)).not.toContain("GENERATED RESUME TEXT");
    expect(d.sections.planUsage.rows[0]).not.toHaveProperty("response_payload");
    expect(d.sections.candidateProfile.rows.every((r) => !("raw_resume_text" in r))).toBe(true);
  });
});

describe("explicit column reads", () => {
  it("every section names its columns (no select-star)", () => {
    for (const sp of SECTION_SPECS) expect(sp.columns && sp.columns.length > 0 && !sp.columns.includes("*")).toBe(true);
  });
  it("drops a column the database lacks and retries instead of hiding the section", async () => {
    const seen: string[] = [];
    const admin: any = {
      auth: { admin: { getUserById: async () => ({ data: { user: null }, error: null }) } },
      from(table: string) {
        let cols = "";
        const b: any = { select: (c: string) => ((cols = c), b), eq: () => b, is: () => b, in: () => b, order: () => b,
          limit: async () => {
            if (table === "page_views") seen.push(cols);
            if (table === "page_views" && cols.split(",").includes("referrer")) return { data: null, error: { message: "column page_views.referrer does not exist" } };
            return { data: table === "page_views" ? [{ id: 1, path: "/jobs", created_at: "2026-12-02T10:00:00Z" }] : [], error: null };
          },
          then: (res: any) => b.limit().then(res) };
        return b;
      },
    };
    const d = await getUserDetail(U, admin);
    expect(d.sections.pageViews.status).toBe("ok");
    expect(d.sections.pageViews.count).toBe(1);
    expect(seen.length).toBe(2);
    expect(seen[0]).toContain("referrer");
    expect(seen[1]).not.toContain("referrer");
  });
  it("missingColumnFrom parses Postgres and PostgREST messages only for known columns", () => {
    expect(missingColumnFrom("column page_views.ghost does not exist", ["ghost"])).toBe("ghost");
    expect(missingColumnFrom("Could not find the 'ghost' column of 'x' in the schema cache", ["ghost"])).toBe("ghost");
    expect(missingColumnFrom("column other does not exist", ["id"])).toBeNull();
    expect(missingColumnFrom("permission denied", ["id"])).toBeNull();
  });
});

describe("journey with tracked events", () => {
  it("merges events into the timeline with readable detail", async () => {
    const rows = [{ created_at: "2026-12-02T10:00:00Z", path: "/jobs", ip_hash: null, user_agent: null }];
    const ev = [
      { created_at: "2026-12-02T10:00:05Z", path: "/jobs", event_type: "feed_impression", properties: { source: "recommended", page: 1, shownCount: 20, totalCount: 85, jobIds: [], filters: { country: "IN" } } },
      { created_at: "2026-12-02T10:01:00Z", path: "/jobs", event_type: "job_click", properties: { jobId: "j1" } },
      { created_at: "2026-12-02T09:59:00Z", path: "/", event_type: "login", properties: { provider: "google" } },
    ];
    const j = await buildJourney(fakeAdmin({}), rows, ev);
    expect(j.map((s) => s.kind)).toEqual(["login", "page_view", "feed_impression", "job_click"]);
    expect(j[2].detail).toContain("20 jobs shown");
    expect(j[2].detail).toContain("total 85");
    expect(j[0].detail).toBe("signed in via google");
  });
});
