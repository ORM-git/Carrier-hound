// @vitest-environment jsdom
/**
 * A deleted resume must not come back. The server delete was never the whole story: the client kept a mirror of the
 * profile in localStorage, cleared it before the server rows went (so the reload that the clear itself triggers
 * re-cached the still-present row), and then served that mirror as the reader's resume when Supabase answered with
 * no row. Measured 15 Dec on the QA Pro account: candidate_profiles held no row and /resume still drew the card.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const state = vi.hoisted(() => ({
  user: { id: "user-1" } as any,
  read: { data: null as any, error: null as any },
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user }, error: null }),
      getSession: async () => ({ data: { session: { access_token: "tok" } }, error: null }),
    },
    from: () => ({
      delete: () => ({ eq: async () => ({ error: null }) }),
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: state.read.data, error: state.read.error }) }),
      }),
    }),
  }),
}));

import {
  deleteCandidateProfile,
  getCandidateProfile,
  getCandidateProfileStorageKey,
  clearCandidateProfileMemoryCache,
} from "@/lib/resume/storage";

const SCOPED = getCandidateProfileStorageKey("user-1");
const LEGACY = "careermonke_candidate_profile";
const profile = {
  name: "THROWAWAY TEST RESUME",
  email: "fixture.deletecheck@example.org",
  phone: "",
  location: "Pune, India",
  headline: "QA Fixture Engineer",
  summary: "Synthetic fixture.",
  skills: ["Fixture Writing", "Test Automation"],
  experience: [],
  education: [],
  certifications: [],
  rawText: "fixture",
  confirmedAt: "2026-12-15T00:00:00.000Z",
  updatedAt: "2026-12-15T00:00:00.000Z",
};

const realFetch = global.fetch;
let sawLocalCopyDuringServerCall: boolean | null = null;

beforeEach(() => {
  state.user = { id: "user-1" };
  state.read = { data: null, error: null };
  sawLocalCopyDuringServerCall = null;
  clearCandidateProfileMemoryCache();
  localStorage.clear();
  global.fetch = vi.fn(async () => {
    // The local copy may only go once both server stores have answered.
    sawLocalCopyDuringServerCall = localStorage.getItem(SCOPED) !== null;
    return new Response(JSON.stringify({ deleted: true }), { status: 200 });
  }) as any;
});

afterEach(() => {
  global.fetch = realFetch;
});

describe("deleteCandidateProfile local copy", () => {
  it("clears the signed-in user's cache key even when no profile read ran first", async () => {
    localStorage.setItem(SCOPED, JSON.stringify(profile));
    localStorage.setItem(LEGACY, JSON.stringify(profile));

    await expect(deleteCandidateProfile()).resolves.toBeUndefined();

    expect(localStorage.getItem(SCOPED)).toBeNull();
    expect(localStorage.getItem(LEGACY)).toBeNull();
  });

  it("clears the local copy only after the server calls have answered", async () => {
    localStorage.setItem(SCOPED, JSON.stringify(profile));

    await deleteCandidateProfile();

    expect(sawLocalCopyDuringServerCall).toBe(true);
    expect(localStorage.getItem(SCOPED)).toBeNull();
  });
});

describe("getCandidateProfile with a server answer", () => {
  it("drops a stale local copy when the server holds no confirmed row", async () => {
    localStorage.setItem(SCOPED, JSON.stringify(profile));
    state.read = { data: null, error: null };

    await expect(getCandidateProfile("user-1")).resolves.toBeNull();

    expect(localStorage.getItem(SCOPED)).toBeNull();
  });

  it("still falls back to the local copy when the server read fails", async () => {
    localStorage.setItem(SCOPED, JSON.stringify(profile));
    state.read = { data: null, error: new Error("network down") };

    const got = await getCandidateProfile("user-1");

    expect(got?.name).toBe("THROWAWAY TEST RESUME");
    expect(localStorage.getItem(SCOPED)).not.toBeNull();
  });

  // An unconfirmed row is a resume mid-parse, not a deleted one. Dropping the local copy there would blank a
  // profile that is about to be confirmed, which is worse than the stale mirror this whole change is about.
  it("keeps the local copy when the server holds a row that is not confirmed yet", async () => {
    localStorage.setItem(SCOPED, JSON.stringify(profile));
    state.read = { data: { name: "IN-PROGRESS PARSE", confirmed_at: null }, error: null };

    const got = await getCandidateProfile("user-1");

    expect(got?.name).toBe("THROWAWAY TEST RESUME");
    expect(localStorage.getItem(SCOPED)).not.toBeNull();
  });
});
