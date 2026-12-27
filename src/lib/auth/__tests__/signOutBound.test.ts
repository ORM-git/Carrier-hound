// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Sign-out is one of the four terminal exits: the reader has asked to leave and there is nothing to do on the page
 * once they have. Everything the reader needs from it - the local purge and the exit - happens after the server call,
 * so a server call that never answers used to hold all of it (live 18 Dec 2026: four sites await this).
 */
const hanging = vi.hoisted(() => ({ hang: true }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      signOut: () => (hanging.hang ? new Promise(() => {}) : Promise.resolve({ error: null })),
    },
  }),
}));

import { signOutUser } from "../session";

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("careermonke_preferences_v1", "x");
  localStorage.setItem("careermonke_candidate_profile_v1", "y");
  hanging.hang = true;
});

afterEach(() => vi.useRealTimers());

describe("signOutUser when the server never answers", () => {
  it("still finishes inside the bound, and still purges the local session", async () => {
    vi.useFakeTimers();
    const p = signOutUser();
    await vi.advanceTimersByTimeAsync(9000);
    await expect(p).resolves.toBeUndefined();
    // The purge is what the reader actually needs, and it must not depend on the server's reply.
    expect(localStorage.getItem("careermonke_preferences_v1")).toBeNull();
    expect(localStorage.getItem("careermonke_candidate_profile_v1")).toBeNull();
  });

  it("negative control: an unanswered server call alone would never settle", async () => {
    const never = new Promise(() => {});
    let settled = false;
    void never.then(() => { settled = true; }, () => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
  });
});
