import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_REASON_LENGTH,
  PROBE_TTL_MS,
  listHiddenJobs,
  moderationAvailable,
  resetModerationProbe,
  setJobHidden,
} from "../jobModeration";

const JOB_ID = "11111111-2222-4333-8444-555555555555";
const ADMIN_ID = "99999999-8888-4777-8666-555555555555";

interface FakeOptions {
  probeError?: any;
  updateError?: any;
  updated?: any;
  rows?: any[] | null;
  listError?: any;
}

function fakeAdmin(opts: FakeOptions = {}) {
  const state = { probeCalls: 0, patches: [] as any[], filters: [] as any[] };
  const admin = {
    from() {
      return {
        select() {
          return {
            limit: async () => {
              state.probeCalls += 1;
              return { error: opts.probeError ?? null };
            },
            eq(column: string, value: any) {
              state.filters.push([column, value]);
              return {
                order() {
                  return {
                    limit: async () => ({ data: opts.rows ?? [], error: opts.listError ?? null }),
                  };
                },
              };
            },
          };
        },
        update(patch: any) {
          state.patches.push(patch);
          return {
            eq(column: string, value: any) {
              state.filters.push([column, value]);
              return {
                select() {
                  return { maybeSingle: async () => ({ data: opts.updated ?? null, error: opts.updateError ?? null }) };
                },
              };
            },
          };
        },
      };
    },
  };
  return { admin, state };
}

const missingColumn = Object.assign(new Error("column jobs.hidden does not exist"), { code: "42703" });

afterEach(() => {
  resetModerationProbe();
  vi.useRealTimers();
});

describe("moderationAvailable", () => {
  it("is available when the probe read succeeds", async () => {
    const { admin } = fakeAdmin();
    const probe = await moderationAvailable(admin);
    expect(probe.available).toBe(true);
    expect(probe.reason).toBeNull();
  });

  it("names the migration when the column is missing, and never says available", async () => {
    const { admin } = fakeAdmin({ probeError: missingColumn });
    const probe = await moderationAvailable(admin);
    expect(probe.available).toBe(false);
    expect(probe.reason).toMatch(/migration has not been applied/);
  });

  it("fails closed on any other probe error", async () => {
    const { admin } = fakeAdmin({ probeError: new Error("connection reset") });
    const probe = await moderationAvailable(admin);
    expect(probe.available).toBe(false);
    expect(probe.reason).toMatch(/connection reset/);
  });

  it("caches the answer for the TTL and re-probes after it", async () => {
    const { admin, state } = fakeAdmin();
    const now = 1_000_000;
    await moderationAvailable(admin, { now });
    await moderationAvailable(admin, { now: now + PROBE_TTL_MS - 1 });
    expect(state.probeCalls).toBe(1);
    await moderationAvailable(admin, { now: now + PROBE_TTL_MS + 1 });
    expect(state.probeCalls).toBe(2);
  });
});

describe("setJobHidden", () => {
  it("refuses with 409 and writes nothing while the migration is missing", async () => {
    const { admin, state } = fakeAdmin({ probeError: missingColumn });
    const out = await setJobHidden(admin, { id: JOB_ID, hidden: true, reason: "spam", actor: ADMIN_ID });
    expect(out.ok).toBe(false);
    expect(out.status).toBe(409);
    expect(out.unavailable).toBe(true);
    expect(state.patches).toHaveLength(0);
  });

  it("rejects a job id that is not a uuid", async () => {
    const { admin } = fakeAdmin();
    const out = await setJobHidden(admin, { id: "not-a-uuid", hidden: true, reason: "spam", actor: ADMIN_ID });
    expect(out.status).toBe(400);
  });

  it("requires a reason to hide", async () => {
    const { admin, state } = fakeAdmin();
    const out = await setJobHidden(admin, { id: JOB_ID, hidden: true, reason: "   ", actor: ADMIN_ID });
    expect(out.status).toBe(400);
    expect(state.patches).toHaveLength(0);
  });

  it("rejects a reason longer than the limit", async () => {
    const { admin } = fakeAdmin();
    const out = await setJobHidden(admin, {
      id: JOB_ID,
      hidden: true,
      reason: "x".repeat(MAX_REASON_LENGTH + 1),
      actor: ADMIN_ID,
    });
    expect(out.status).toBe(400);
  });

  it("hides a job with the actor, the time and the reason on the row", async () => {
    const updated = { id: JOB_ID, title: "Staff Engineer", hidden: true, hidden_at: "2026-12-13T06:00:00.000Z", hidden_reason: "spam" };
    const { admin, state } = fakeAdmin({ updated });
    const out = await setJobHidden(admin, { id: JOB_ID, hidden: true, reason: " spam ", actor: ADMIN_ID });
    expect(out.ok).toBe(true);
    const patch = state.patches[0];
    expect(patch.hidden).toBe(true);
    expect(patch.hidden_reason).toBe("spam");
    expect(patch.hidden_by).toBe(ADMIN_ID);
    expect(typeof patch.hidden_at).toBe("string");
    expect(state.filters).toContainEqual(["id", JOB_ID]);
    expect(out.job).toEqual(updated);
  });

  it("unhides a job and clears the audit fields rather than leaving a stale reason", async () => {
    const updated = { id: JOB_ID, title: "Staff Engineer", hidden: false, hidden_at: null, hidden_reason: null };
    const { admin, state } = fakeAdmin({ updated });
    const out = await setJobHidden(admin, { id: JOB_ID, hidden: false, actor: ADMIN_ID });
    expect(out.ok).toBe(true);
    const patch = state.patches[0];
    expect(patch).toEqual({ hidden: false, hidden_at: null, hidden_reason: null, hidden_by: null });
  });

  it("answers 404 when the update matches no row", async () => {
    const { admin } = fakeAdmin({ updated: null });
    const out = await setJobHidden(admin, { id: JOB_ID, hidden: true, reason: "spam", actor: ADMIN_ID });
    expect(out.status).toBe(404);
  });

  it("surfaces an update error instead of claiming success", async () => {
    const { admin } = fakeAdmin({ updateError: new Error("permission denied") });
    const out = await setJobHidden(admin, { id: JOB_ID, hidden: true, reason: "spam", actor: ADMIN_ID });
    expect(out.ok).toBe(false);
    expect(out.status).toBe(500);
    expect(out.error).toMatch(/permission denied/);
  });
});

describe("listHiddenJobs", () => {
  it("returns available:false and no rows while the migration is missing", async () => {
    const { admin } = fakeAdmin({ probeError: missingColumn });
    const out = await listHiddenJobs(admin);
    expect(out.available).toBe(false);
    expect(out.jobs).toEqual([]);
    expect(out.reason).toMatch(/migration has not been applied/);
  });

  it("reads only hidden jobs, newest first", async () => {
    const rows = [{ id: JOB_ID, title: "Staff Engineer", company: "Acme", hidden_at: "2026-12-13T06:00:00.000Z", hidden_reason: "spam", hidden_by: ADMIN_ID }];
    const { admin, state } = fakeAdmin({ rows });
    const out = await listHiddenJobs(admin, { limit: 10 });
    expect(out.available).toBe(true);
    expect(out.jobs).toEqual(rows);
    expect(state.filters).toContainEqual(["hidden", true]);
  });

  it("reports a read error instead of an empty list that looks clean", async () => {
    const { admin } = fakeAdmin({ listError: new Error("statement timeout") });
    const out = await listHiddenJobs(admin);
    expect(out.available).toBe(false);
    expect(out.reason).toMatch(/statement timeout/);
  });
});
