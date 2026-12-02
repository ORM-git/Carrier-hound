import { describe, expect, it } from "vitest";
import { USER_ID_RE, buildJourney, getUserDetail, redact, resolveJobViews, tabOf } from "../userDetail";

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
    expect(r).toEqual({ user_id: U, headline: "Dev", raw_resume_text_chars: 5 });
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
    expect(d.sections.candidateProfile.rows[0]).toMatchObject({ headline: "Dev", raw_resume_text_chars: 13 });
    expect(d.sections.aiGenerations.status).toBe("unavailable");
    expect(d.sections.aiGenerations.error).toContain("ai_generations");
    expect(d.notStored.join(" ")).toContain("impressions");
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
