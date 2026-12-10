import { describe, it, expect } from "vitest";
import { feedPreferencesChanged, loadFeedContext, EMPTY_FEED_CONTEXT, type FeedContextReads } from "@/lib/jobs/feedContext";

const user = { id: "u1", email: "u1@example.com" } as any;
const prefs = { roles: ["Frontend Developer"], updatedAt: "2026-12-10T00:00:00.000Z" } as any;
const apps = [{ id: "a1", jobId: "j1", stage: "applied" }] as any[];

const baseReads = (over: Partial<FeedContextReads> = {}): FeedContextReads => ({
  getAuthUser: async () => user,
  getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }),
  getCandidateProfile: async () => null,
  getTrackedApplications: async () => apps,
  getUserPreferencesWithDeadline: async () => prefs,
  ...over,
});

describe("feed context gate (issue #1594)", () => {
  it("a tracker read that never settles cannot hold the gate past its deadline", async () => {
    const started = Date.now();
    const res = await loadFeedContext(
      baseReads({ getTrackedApplications: () => new Promise<any[]>(() => {}) }),
      120
    );
    const elapsed = Date.now() - started;
    expect(res.timedOut).toBe(true);
    // Ready regardless: the feed must be allowed to request page 1.
    expect(res.context.user).toEqual(user);
    expect(res.context.applications).toEqual([]);
    expect(elapsed).toBeLessThan(2000);
  }, 15000);

  it("a preferences read that never settles cannot hold the gate past its deadline", async () => {
    const res = await loadFeedContext(
      baseReads({ getUserPreferencesWithDeadline: () => new Promise<any>(() => {}) }),
      120
    );
    expect(res.timedOut).toBe(true);
    expect(res.context.user).toEqual(user);
    expect(res.context.preferences).toBeNull();
  }, 15000);

  it("the normal path keeps the real values and does not time out", async () => {
    const res = await loadFeedContext(baseReads(), 5000);
    expect(res.timedOut).toBe(false);
    expect(res.context.isPro).toBe(true);
    expect(res.context.applications).toEqual(apps);
    expect(res.context.preferences).toEqual(prefs);
    expect(res.context.resumeState).toBe("none");
  }, 15000);

  it("a rejected primary read still yields a ready context", async () => {
    const res = await loadFeedContext(
      baseReads({ getAuthUser: async () => { throw new Error("auth boom"); } }),
      5000
    );
    expect(res.context.user).toBeNull();
    expect(res.timedOut).toBe(false);
  }, 15000);

  it("the tracker rows arrive on lateApplications after the deadline instead of being lost", async () => {
    const slowApps = new Promise<any[]>((resolve) => setTimeout(() => resolve(apps), 200));
    const res = await loadFeedContext(baseReads({ getTrackedApplications: () => slowApps }), 80);
    expect(res.timedOut).toBe(true);
    expect(res.context.applications).toEqual([]);
    expect(await res.lateApplications).toEqual(apps);
  }, 15000);

  it("no signed-in user settles immediately with an empty context", async () => {
    const res = await loadFeedContext(baseReads({ getAuthUser: async () => null }), 5000);
    expect(res.timedOut).toBe(false);
    expect(res.context.user).toBeNull();
    expect(res.context.applications).toEqual([]);
    expect(res.context.preferences).toBeNull();
    expect(await res.lateApplications).toBeNull();
  }, 15000);

  it("late preferences that differ from what the feed used are worth a second request", async () => {
    const res = await loadFeedContext(baseReads({ getUserPreferencesWithDeadline: () => new Promise<any>(() => {}) }), 60);
    expect(res.timedOut).toBe(true);
    // The feed ran without them, so a late, different value must be applied.
    expect(feedPreferencesChanged(res.context.preferences, prefs)).toBe(true);
  }, 15000);

  it("late preferences identical to what the feed used fire nothing", async () => {
    expect(feedPreferencesChanged(prefs, { ...prefs })).toBe(false);
    expect(feedPreferencesChanged(null, null)).toBe(false);
  }, 15000);

  it("late preferences are delivered after the deadline instead of being dropped", async () => {
    const slowPrefs = new Promise<any>((resolve) => setTimeout(() => resolve(prefs), 200));
    const res = await loadFeedContext(baseReads({ getUserPreferencesWithDeadline: () => slowPrefs }), 60);
    expect(res.timedOut).toBe(true);
    expect(await res.latePreferences).toEqual(prefs);
  }, 15000);

});
