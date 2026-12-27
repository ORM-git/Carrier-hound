// @vitest-environment jsdom
// The read has to say whether the server answered. Before this, a failed or timed-out applications query fell through to
// the local copy alone, so "we could not ask" arrived at the page as "there is nothing" - the false empty board the
// owner named on 10 Dec. getTrackedApplications still never fails: the five mutation helpers in this module await it,
// and a failed read must not become a failed "Add application" in the window where the local path works.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type RemoteResult = { data: any[] | null; error: any };

const remote = vi.hoisted(() => ({ result: { data: [], error: null } as RemoteResult, calls: 0 }));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: "u-read-failure" } } } }) },
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => {
            remote.calls += 1;
            return Promise.resolve(remote.result);
          },
        }),
      }),
    }),
  }),
}));

const STORAGE_KEY = "careermonke_applications_u-read-failure";

let storage: typeof import("@/lib/tracker/storage");

beforeEach(async () => {
  remote.calls = 0;
  remote.result = { data: [], error: null };
  localStorage.clear();
  storage = await import("@/lib/tracker/storage");
  storage.invalidateTrackedApplicationsCache();
});
afterEach(() => localStorage.clear());

describe("the tracker read says whether the server answered", () => {
  it("a failed read with nothing local reports readFailed, and the array form still resolves empty", async () => {
    remote.result = { data: null, error: new Error("Applications query timeout") };

    const read = await storage.readTrackedApplications();
    expect(read.readFailed).toBe(true);
    expect(read.apps).toEqual([]);

    // The mutation helpers' entry point must not start throwing on the same condition.
    await expect(storage.getTrackedApplications()).resolves.toEqual([]);
  });

  it("a failed read with a local copy still reports readFailed, and serves what it has", async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([{ id: "local-1", stage: "applied", title: "Engineer", company: "Acme" }]));
    remote.result = { data: null, error: new Error("Applications query timeout") };

    const read = await storage.readTrackedApplications();
    expect(read.readFailed).toBe(true);
    expect(read.apps.map((a) => a.id)).toEqual(["local-1"]);
  });

  it("a read that answered with nothing is not a failure", async () => {
    remote.result = { data: [], error: null };
    const read = await storage.readTrackedApplications();
    expect(read.readFailed).toBe(false);
    expect(read.apps).toEqual([]);
  });

  it("a read that answered with rows is not a failure", async () => {
    remote.result = {
      data: [{ id: "remote-1", job_id: "j1", company: "Acme", title: "Engineer", location: "Remote", stage: "applied" }],
      error: null,
    };
    const read = await storage.readTrackedApplications();
    expect(read.readFailed).toBe(false);
    expect(read.apps.map((a) => a.id)).toEqual(["remote-1"]);
  });
});
