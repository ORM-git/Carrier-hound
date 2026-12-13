// @vitest-environment jsdom
/**
 * Owner report, 13 Dec (Pro session): the browser held a full profile under careermonke_preferences - roles,
 * categories, level, employment types, locations, country, eligibility - and the feed request carried only page,
 * pageSize and remotePreference=any. The feed was ranked against nothing while the page showed the profile.
 *
 * Cause: getUserPreferences read user_preferences and only that, wrote the row into localStorage on success, and
 * returned emptyUserPreferences() when there was no row - it never read the stored copy back.
 *
 * The fix is the read, not the write: fall back to the stored copy when the row is absent. A row is never written
 * from localStorage, because that turns a cache into a source and can resurrect preferences a reader cleared.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUserPreferences } from "../session";

const KEY = "careermonke_preferences";
const STORED = {
  roles: ["Software Engineer"], experienceLevel: "mid", remotePreference: "any",
  locations: ["India"], country: "India", countryCode: "IN", categories: ["engineering"],
  employmentTypes: ["full-time"],
};

const clientReturning = (data: any) => ({
  from: () => {
    const b: any = {
      select: () => b, eq: () => b, is: () => b,
      maybeSingle: async () => ({ data, error: null }),
      then: (res: any) => Promise.resolve({ data, error: null }).then(res),
    };
    return b;
  },
});

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe("an account with no preferences row is ranked against what the browser remembers", () => {
  it("returns the stored profile instead of blanks when the row is absent", async () => {
    localStorage.setItem(KEY, JSON.stringify(STORED));
    const prefs = await getUserPreferences("user-without-row", clientReturning(null) as any);
    expect(prefs.roles).toEqual(["Software Engineer"]);
    expect(prefs.locations).toEqual(["India"]);
  });

  it("still returns blanks when there is neither a row nor a stored profile", async () => {
    const prefs = await getUserPreferences("user-without-row", clientReturning(null) as any);
    expect(prefs.roles ?? []).toEqual([]);
  });

  it("prefers the row over the stored copy when the row exists", async () => {
    localStorage.setItem(KEY, JSON.stringify(STORED));
    const row = { ...STORED, roles: ["Data Engineer"], remote_preference: "any", experience_level: "senior" };
    const prefs = await getUserPreferences("user-with-row", clientReturning(row) as any);
    expect(prefs.roles).toEqual(["Data Engineer"]);
  });

  it("never writes a row from the cache: the read is the whole fix", async () => {
    localStorage.setItem(KEY, JSON.stringify(STORED));
    const writes: string[] = [];
    const client: any = {
      from: (t: string) => {
        const b: any = {
          select: () => b, eq: () => b, is: () => b,
          maybeSingle: async () => ({ data: null, error: null }),
          insert: (v: any) => { writes.push(JSON.stringify(v)); return b; },
          upsert: (v: any) => { writes.push(JSON.stringify(v)); return b; },
          update: (v: any) => { writes.push(JSON.stringify(v)); return b; },
          then: (res: any) => Promise.resolve({ data: null, error: null }).then(res),
        };
        return b;
      },
    };
    await getUserPreferences("user-without-row", client);
    expect(writes).toEqual([]);
  });
});
