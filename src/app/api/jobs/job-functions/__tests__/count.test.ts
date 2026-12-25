import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Confirm(N) count answers from the facet snapshot, not from a scan (25 Dec 2026).
 *
 * Measured live before this change: every call to this route answered `{"ok":false,"error":"timeout"}` with HTTP 200 in
 * ~1.0s, for Healthcare and for Software/Internet/AI alike - so the flyout's confirm button had no number for any pick
 * and nothing alarmed, because the failure is a 200 and the response is `no-store`. A count has no LIMIT, so an exact
 * count over a pick always pays the whole read of that pick's rows; the number already exists in
 * public.job_function_facet_snapshot, which the drawer at /api/jobs/job-functions already reads.
 *
 * These cells pin: the snapshot answers (and the jobs table is never touched), the live count is still the fallback when
 * the row is absent or stale, and a section pick sums only its own rows.
 */
const h = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  snapshotRows: null as null | any[],
  snapshotComputedAt: null as null | string,
  liveCount: 4242,
  pillCount: 777,
  pillRpcCalls: 0,
  jobsQueries: 0,
  snapshotReads: 0,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: h.env }) }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      if (table === "job_function_facet_snapshot") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => {
                h.snapshotReads += 1;
                return {
                  data: h.snapshotRows ? { rows: h.snapshotRows, computed_at: h.snapshotComputedAt } : null,
                  error: null,
                };
              },
            }),
          }),
        };
      }
      // The live count path: a head/exact count, so every method chains and the builder is thenable.
      const builder: any = {
        then: (ok: any) => {
          h.jobsQueries += 1;
          return Promise.resolve({ count: h.liveCount, error: null }).then(ok);
        },
      };
      for (const m of ["select", "or", "eq", "in", "is", "order", "limit"]) builder[m] = () => builder;
      return builder;
    },
    rpc: async (name: string) => {
      if (name === "jobs_matching_job_function_pill_count") {
        h.pillRpcCalls += 1;
        return { data: h.pillCount, error: null };
      }
      return { data: { allowed: true, retry_after: 0, current_count: 1 }, error: null };
    },
  }),
}));

import { GET } from "../count/route";

const call = (qs: string) => GET(new Request(`https://careermonke.com/api/jobs/job-functions/count?${qs}`));

const SNAPSHOT = [
  { category: "Healthcare", section: "Clinical", pill: null, jobs: 63000 },
  { category: "Healthcare", section: "Nursing", pill: "Registered Nurse", jobs: 96 },
  { category: "Sales", section: "Field Sales", pill: null, jobs: 56828 },
];

beforeEach(() => {
  h.env = {
    JOB_FUNCTION_PILL_FILTER_ENABLED: "true",
    SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-key",
  };
  h.snapshotRows = SNAPSHOT;
  h.snapshotComputedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  h.liveCount = 4242;
  h.pillCount = 777;
  h.pillRpcCalls = 0;
  h.jobsQueries = 0;
  h.snapshotReads = 0;
});

afterEach(() => {
  h.snapshotRows = null;
});

describe("the confirm count reads the snapshot", () => {
  it("sums the pick's rows and never queries the jobs table", async () => {
    const res = await call("jobFunctionCategory=Healthcare");
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.count).toBe(63096);
    expect(body.source).toBe("snapshot");
    // The point of the change: no scan. A live count here is the 1.0s timeout the reader was getting.
    expect(h.jobsQueries).toBe(0);
  });

  it("a section pick sums only its own rows", async () => {
    const body = await (await call("jobFunctionCategory=Healthcare&jobFunctionSection=Nursing")).json();
    expect(body.count).toBe(96);
    expect(h.jobsQueries).toBe(0);
  });

  it("falls back to the live count when the snapshot row is absent", async () => {
    h.snapshotRows = null;
    const body = await (await call("jobFunctionCategory=Healthcare")).json();
    expect(body.ok).toBe(true);
    expect(body.count).toBe(4242);
    expect(body.source).toBeUndefined();
    expect(h.jobsQueries).toBe(1);
  });

  it("treats a snapshot older than the freshness ceiling as absent", async () => {
    h.snapshotComputedAt = new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString();
    const body = await (await call("jobFunctionCategory=Healthcare")).json();
    expect(body.count).toBe(4242);
    expect(h.jobsQueries).toBe(1);
  });

  it("a pick the snapshot does not carry is a miss, not a zero", async () => {
    const body = await (await call("jobFunctionCategory=Legal")).json();
    // Zero would be a number the reader could act on ("there is nothing here"), which is exactly what the drawer must
    // never say on the strength of a snapshot that does not mention the pick.
    expect(body.count).toBe(4242);
    expect(h.jobsQueries).toBe(1);
  });

  it("a pill pick answers from the snapshot, and counts only the pill's own rows", async () => {
    // The pill is narrower than its section: Registered Nurse is 96 inside Clinical's 63,000, so answering the section
    // would be a number for a question the reader did not ask.
    const body = await (await call("jobFunctionPill=Registered%20Nurse")).json();
    expect(body.ok).toBe(true);
    expect(body.count).toBe(96);
    expect(body.source).toBe("snapshot");
    expect(h.pillRpcCalls).toBe(0);
  });

  it("a pill the snapshot does not carry falls back to the RPC instead of answering zero", async () => {
    const body = await (await call("jobFunctionPill=Unlisted%20Pill")).json();
    // Zero would tell the reader there is nothing under that pill, which is exactly what a snapshot that does not
    // mention it cannot say.
    expect(body.count).toBe(777);
    expect(h.pillRpcCalls).toBe(1);
  });
});
