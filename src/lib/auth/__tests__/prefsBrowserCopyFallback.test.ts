// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

import { getUserPreferences } from "@/lib/auth/session";

/**
 * Owner, 13 Dec: the browser copy of a reader's preferences was written and never read.
 *
 * `getUserPreferences` is the only source the feed builds its ranking inputs from. It read `user_preferences` and
 * nothing else: with a row it wrote the copy into localStorage, and with no row it returned blank preferences and
 * ignored the copy it had just been keeping up to date. A reader whose preferences exist only in the browser - the
 * QA account is one, 1 of 17 active subscriptions - set their roles and the feed asked the server to rank against
 * nothing. The captured request from that account carried `page`, `pageSize` and `remotePreference=any`: exactly what
 * an empty preferences object produces.
 *
 * The fix is the read, not the write. Writing a row derived from the copy at sign-in would turn a cache into a
 * source and could resurrect preferences a reader deliberately cleared.
 */

const USER = "user-11111111-2222-3333-4444-555555555555";
const OTHER = "user-99999999-8888-7777-6666-555555555555";

const prefs = (over: Record<string, unknown> = {}) => ({
  roles: ["Full-Stack Developer"],
  categories: ["engineering"],
  experienceLevel: "mid",
  employmentTypes: ["full-time"],
  locations: ["India"],
  remotePreference: "any",
  country: "India",
  countryCode: "IN",
  onboardingCompleted: true,
  eligibilityFilter: true,
  updatedAt: "2026-12-03T02:38:49.306Z",
  ...over,
});

/** A supabase client whose every read answers the same way: the row (or none), and whether a tombstone exists. */
function client({ row = null as any, cleared = false, failWide = false } = {}) {
  const calls: string[] = [];
  /** Every write the code under test attempts. The fallback must never make the cache a source. */
  const writes: string[] = [];
  const builder = (kind: "row" | "tombstone") => {
    const b: any = {
      select: () => b,
      eq: () => b,
      is: () => b,
      not: () => b,
      limit: () => b,
      maybeSingle: async () => {
        calls.push(kind);
        if (kind === "tombstone") return { data: cleared ? { deleted_at: "2026-12-01T00:00:00Z" } : null, error: null };
        if (failWide) return { data: null, error: { code: "57014", message: "statement timeout" } };
        return { data: row, error: null };
      },
    };
    return b;
  };
  const recordWrite = (name: string) => {
    writes.push(name);
    const chain: any = {
      select: () => chain,
      single: async () => ({ data: null, error: null }),
      maybeSingle: async () => ({ data: null, error: null }),
      then: (resolve: any) => Promise.resolve({ data: null, error: null }).then(resolve),
    };
    return chain;
  };
  return {
    calls,
    writes,
    from: () => ({
      ...builder("row"),
      select: (cols: string) => (cols === "deleted_at" ? builder("tombstone") : builder("row")),
      insert: () => recordWrite("insert"),
      upsert: () => recordWrite("upsert"),
      update: () => recordWrite("update"),
      delete: () => recordWrite("delete"),
    }),
  } as any;
}

const writeCopy = (owner: string | null, value: unknown) => {
  localStorage.setItem("careermonke_preferences", JSON.stringify(value));
  if (owner) localStorage.setItem("careermonke_preferences_owner", owner);
  else localStorage.removeItem("careermonke_preferences_owner");
};

beforeEach(() => {
  localStorage.clear();
});

describe("a reader whose preferences exist only in the browser", () => {
  it("gets their stored profile back instead of blank preferences", async () => {
    writeCopy(USER, prefs());
    const supabase = client({ row: null });

    const result = await getUserPreferences(USER, supabase);

    expect(result.roles).toEqual(["Full-Stack Developer"]);
    expect(result.locations).toEqual(["India"]);
    expect(result.countryCode).toBe("IN");
    expect(result.onboardingCompleted).toBe(true);
  });

  it("performs no write: the copy can never become a source", async () => {
    writeCopy(USER, prefs());
    const supabase = client({ row: null });

    await getUserPreferences(USER, supabase);

    expect(supabase.writes).toEqual([]);
  });

  it("never gets another account's copy, even with a row missing", async () => {
    writeCopy(OTHER, prefs({ roles: ["Someone Else's Job"] }));
    const supabase = client({ row: null });

    const result = await getUserPreferences(USER, supabase);

    expect(result.roles).toEqual([]);
    expect(result.locations).toEqual([]);
  });

  it("never gets an untagged copy - an older build's, or one written before the tag existed", async () => {
    writeCopy(null, prefs());

    const result = await getUserPreferences(USER, client({ row: null }));

    expect(result.roles).toEqual([]);
  });

  it("does not resurrect preferences the reader cleared", async () => {
    writeCopy(USER, prefs());
    const supabase = client({ row: null, cleared: true });

    const result = await getUserPreferences(USER, supabase);

    expect(result.roles).toEqual([]);
    // And the stale copy is dropped, so nothing reads it later either.
    expect(localStorage.getItem("careermonke_preferences")).toBeNull();
    expect(localStorage.getItem("careermonke_preferences_owner")).toBeNull();
  });

  it("keeps the stored profile when the read fails rather than answering blank", async () => {
    writeCopy(USER, prefs());
    const supabase = client({ row: null, failWide: true });

    const result = await getUserPreferences(USER, supabase);

    expect(result.roles).toEqual(["Full-Stack Developer"]);
  });

  it("does not resurrect a cleared profile when the wide read is failing", async () => {
    // The reviewer's probe against #2050: tombstone set, wide select answering 57014. The tombstone check lived only
    // on the main no-row path, so this branch - the one that exists for a failing database - handed the copy back.
    writeCopy(USER, prefs());
    const supabase = client({ row: null, cleared: true, failWide: true });

    const result = await getUserPreferences(USER, supabase);

    expect(result.roles).toEqual([]);
    expect(localStorage.getItem("careermonke_preferences")).toBeNull();
  });

  it("does not resurrect a cleared profile when the base-row retry also finds nothing", async () => {
    writeCopy(USER, prefs());
    const supabase = client({ row: null, cleared: true });

    const result = await getUserPreferences(USER, supabase);

    expect(result.roles).toEqual([]);
  });
});

describe("a reader who has a row", () => {
  it("gets the row, and the copy is re-tagged to that account", async () => {
    writeCopy(OTHER, prefs({ roles: ["Stale"] }));
    const row = {
      user_id: USER,
      roles: ["Data Engineer"],
      categories: ["data"],
      experience_level: "senior",
      employment_types: ["full-time"],
      locations: ["Berlin"],
      remote_preference: "remote",
      country: "Germany",
      country_code: "DE",
      onboarding_completed: true,
      eligibility_filter: true,
      updated_at: "2026-12-12T00:00:00Z",
      deleted_at: null,
    };

    const result = await getUserPreferences(USER, client({ row }));

    expect(result.roles).toEqual(["Data Engineer"]);
    expect(result.locations).toEqual(["Berlin"]);
    expect(localStorage.getItem("careermonke_preferences_owner")).toBe(USER);
    const stored = JSON.parse(localStorage.getItem("careermonke_preferences") || "{}");
    expect(stored.roles).toEqual(["Data Engineer"]);
  });
});
