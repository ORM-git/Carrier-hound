// @vitest-environment jsdom
// Owner report 11 Dec: a failed save was lost with only a console.warn. Every save now goes through /api/resume/profile
// (31 Dec 2026), which checks the plan, and its message is what the user is shown. The browser never writes the table.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  upsertCalls: 0,
  session: { access_token: "session-token", user: { id: "user-1" } } as any,
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: h.session } }),
      getUser: async () => ({ data: { user: h.session?.user ?? null } }),
    },
    from: () => ({
      upsert: async () => {
        h.upsertCalls += 1;
        return { error: null };
      },
    }),
  }),
}));

import { saveConfirmedCandidateProfile } from "@/lib/resume/storage";

const profile = {
  name: "Server Fallback",
  email: "fixture@example.invalid",
  phone: "",
  location: "",
  headline: "",
  summary: "",
  skills: [],
  experience: [],
  education: [],
  certifications: [],
  rawText: "",
  confirmedAt: "2026-12-11T00:00:00.000Z",
  updatedAt: "2026-12-11T00:00:00.000Z",
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  h.upsertCalls = 0;
  localStorage.clear();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("saving a confirmed profile goes through the server route", () => {
  it("posts the row to the server route and resolves when the route saves it", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });

    await expect(saveConfirmedCandidateProfile(profile as any)).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/resume/profile");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer session-token");
    const body = JSON.parse(init.body);
    // The owner is the session's, so the browser does not name one.
    expect(body.profile.user_id).toBeUndefined();
    expect(h.upsertCalls).toBe(0);
    expect(localStorage.getItem("careermonke_candidate_profile_user-1")).toContain("Server Fallback");
    expect(body.profile.confirmed_at).toBeTruthy();
  });

  it("throws the server's reason when the route cannot save either", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: "Your resume could not be saved: column certifications does not exist" }),
    });

    await expect(saveConfirmedCandidateProfile(profile as any)).rejects.toThrow(
      /column certifications does not exist/
    );
  });

  it("a refused save is not shown as saved: nothing is kept in the browser and no page is told", async () => {
    const told = vi.fn();
    window.addEventListener("careermonke_profile_updated", told);
    fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "Pro plan required", code: "PRO_REQUIRED" }) });
    await expect(saveConfirmedCandidateProfile(profile as any)).rejects.toThrow("Pro plan required");
    expect(localStorage.length).toBe(0);
    expect(told).not.toHaveBeenCalled();
    window.removeEventListener("careermonke_profile_updated", told);
  });

  it("names the session as the reason when there is no token to send", async () => {
    h.session = null;

    await expect(saveConfirmedCandidateProfile(profile as any)).rejects.toThrow(/session expired/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
