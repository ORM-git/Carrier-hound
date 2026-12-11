// The request contract for enriching rows already on screen: one POST for the ids that need it, deduped, never a row
// that already carries its Pro data, and silence on failure. The page test covers when it fires; this covers what it
// sends and what it does when the request goes wrong.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveJob } from "@/lib/jobs/service";

const posts: any[] = [];

function fakeClient() {
  return {
    auth: {
      getSession: async () => ({ data: { session: { access_token: "tok" } }, error: null }),
      getUser: async () => ({ data: { user: { id: "u1" } }, error: null }),
    },
    from: () => {
      throw new Error("FIXTURE: enrichOnScreenJobs must not read the jobs table");
    },
  };
}

function job(id: string, over: Partial<LiveJob> = {}): LiveJob {
  return {
    id,
    title: `Role ${id}`,
    company: "Verified Employer",
    location: "Remote",
    date: "2026-12-01T00:00:00.000Z",
    salary: "",
    ...over,
  } as LiveJob;
}

beforeEach(() => {
  posts.length = 0;
  (globalThis as any).__mockSupabaseClient = fakeClient();
  (globalThis as any).fetch = vi.fn(async (url: any, init: any) => {
    posts.push(JSON.parse(init?.body || "{}"));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        jobs: (JSON.parse(init?.body || "{}").ids || []).map((id: string) => ({
          id,
          company: `Co ${id}`,
          logo_url: `https://cdn.invalid/${id}.png`,
        })),
      }),
    } as any;
  });
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  delete (globalThis as any).fetch;
});

describe("enrichOnScreenJobs", () => {
  it("sends one request for the ids that need it, deduped, skipping rows that already have their Pro data", async () => {
    const { enrichOnScreenJobs } = await import("@/lib/jobs/service");
    const rows = [
      job("a"),
      job("a"), // the same row twice: the feed can hold duplicates across a page boundary
      job("b", { lean: true }), // already enriched by the feed
      job("c", { proUnlockError: { status: 500, message: "failed" } }), // a failed unlock is not retried from here
      job("d"),
    ];
    const changed = await enrichOnScreenJobs(rows);

    expect(posts.length).toBe(1);
    expect([...posts[0].ids].sort()).toEqual(["a", "d"]);
    expect(posts[0].lean).toBe(true);
    // Only the rows whose fields actually moved come back, so the page repaints nothing that did not change.
    expect(changed.map((j) => j.id).sort()).toEqual(["a", "d"]);
    expect(changed.find((j) => j.id === "a")!.company).toBe("Co a");
  });

  it("asks for nothing when every row already has its Pro data", async () => {
    const { enrichOnScreenJobs } = await import("@/lib/jobs/service");
    const changed = await enrichOnScreenJobs([job("a", { lean: true }), job("b", { lean: true })]);
    expect(posts.length).toBe(0);
    expect(changed).toEqual([]);
  });

  it("stays silent and changes nothing when the request fails", async () => {
    (globalThis as any).fetch = vi.fn(async () => {
      throw new Error("network down");
    });
    const { enrichOnScreenJobs } = await import("@/lib/jobs/service");
    const rows = [job("a")];
    const changed = await enrichOnScreenJobs(rows);
    expect(changed).toEqual([]);
    expect(rows[0].company).toBe("Verified Employer");
  });

  it("stays silent on a non-ok answer", async () => {
    (globalThis as any).fetch = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as any);
    const { enrichOnScreenJobs } = await import("@/lib/jobs/service");
    expect(await enrichOnScreenJobs([job("a")])).toEqual([]);
  });
});
