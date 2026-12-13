// @vitest-environment jsdom
// Owner report 11 Dec: the browser upsert to candidate_profiles failed for a signed-in user and the save was lost
// with only a console.warn. The write now retries through /api/resume/profile, which writes with the service role
// from the verified session, and its message is what the user is shown. Remove the saveCandidateProfileViaServer
// call in src/lib/resume/storage.ts and these tests go red.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  upsertError: null as any,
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
        return { error: h.upsertError };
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
  h.upsertError = null;
  h.upsertCalls = 0;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("saving a confirmed profile when the browser write fails", () => {
  it("posts the row to the server route and resolves when the route saves it", async () => {
    h.upsertError = { message: "permission denied for table candidate_profiles", code: "42501" };
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });

    await expect(saveConfirmedCandidateProfile(profile as any)).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/resume/profile");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer session-token");
    const body = JSON.parse(init.body);
    expect(body.profile.user_id).toBe("user-1");
    expect(body.profile.confirmed_at).toBeTruthy();
  });

  it("throws the server's reason when the route cannot save either", async () => {
    h.upsertError = { message: "permission denied for table candidate_profiles", code: "42501" };
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: "Your resume could not be saved: column certifications does not exist" }),
    });

    await expect(saveConfirmedCandidateProfile(profile as any)).rejects.toThrow(
      /column certifications does not exist/
    );
  });

  it("does not touch the network when the browser write succeeds", async () => {
    await expect(saveConfirmedCandidateProfile(profile as any)).resolves.toBeUndefined();
    expect(h.upsertCalls).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the session as the reason when there is no token to send", async () => {
    h.session = null;
    h.upsertError = { message: "permission denied for table candidate_profiles", code: "42501" };

    await expect(saveConfirmedCandidateProfile(profile as any)).rejects.toThrow(/session expired/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
