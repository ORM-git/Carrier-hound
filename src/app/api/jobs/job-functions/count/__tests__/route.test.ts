import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Confirm number for a PILL pick (owner, 24 Dec 2026).
 *
 * Why this file exists: on 24 Dec a pill answered `{"ok":false,"error":"unsupported"}` while the flyout showed the
 * pill selected - the pick reached the URL, the number never came back, and nothing in CI noticed. The route now
 * calls `jobs_matching_job_function_pill_count` (20261224h). These cells pin that call and its answers.
 *
 * They are written to FAIL against the guard: with `if (args.p_pill?.length) return {ok:false,error:"unsupported"}`
 * the first two cells get `unsupported` and no count. That is the regression they exist to catch, so a revert turns
 * this file red instead of leaving it to whoever reads the diff.
 *
 * The two bounds, and where they can disagree: the function carries its own 900ms statement_timeout (20261224h) and
 * this route races the same call at 900ms (COUNT_BUDGET_MS). Their clocks start at different moments - the
 * function's inside Postgres, the route's before the request leaves the edge - so the route is the stricter of the
 * two by however long the round trip takes. Measured 24 Dec: `Backend Engineer` took 793ms server-side, 107ms under
 * the backstop, so a pill near that line can answer a number on one call and `timeout` on the next. That is the safe
 * direction: either bound answering gives `timeout` and the control shows no number, never a wrong one. A route race
 * that returns first does not cancel the query; the function's own timeout ends it, so nothing runs unbounded. The
 * failure to watch for is a client that reads a missing number as 0 - `count: 0` is pinned below as a real answer.
 */

const h = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  calls: [] as { name: string; args: any }[],
  rpc: null as null | ((name: string, args: any) => any),
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: h.env }) }));

import { GET } from "../route";

const PILL_RPC = "jobs_matching_job_function_pill_count";

const call = (qs: string) => GET(new Request(`https://careermonke.com/api/jobs/job-functions/count${qs}`));

beforeEach(() => {
  h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true" };
  h.calls = [];
  h.rpc = null;
  // getSupabaseAdminClient hands back this client in the test environment (serviceHandler.ts). The route builds it
  // from the request context rather than process.env, which is the thing the sibling route test pins.
  (globalThis as any).__mockSupabaseClient = {
    rpc: async (name: string, args: any) => {
      h.calls.push({ name, args });
      return h.rpc!(name, args);
    },
  };
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  vi.useRealTimers();
});

describe("count route: a pill pick is counted", () => {
  it("answers the pill's number, through the pill function", async () => {
    h.rpc = () => ({ data: 2385, error: null });
    const res = await call("?jobFunctionPill=Backend+Engineer");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, count: 2385 });
    expect(h.calls).toEqual([{ name: PILL_RPC, args: { p_pill: ["Backend Engineer"] } }]);
  });

  it("never answers `unsupported` for a pill", async () => {
    h.rpc = () => ({ data: 168, error: null });
    const body: any = await (await call("?jobFunctionPill=Clinical+Research+Associate")).json();
    expect(body.ok).toBe(true);
    expect(body.error).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("unsupported");
  });

  it("counts two pills as their union, in one call", async () => {
    h.rpc = () => ({ data: 2553, error: null });
    const body = await (await call("?jobFunctionPill=Backend+Engineer,Data+Scientist")).json();
    expect(body).toEqual({ ok: true, count: 2553 });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].args.p_pill).toEqual(["Backend Engineer", "Data Scientist"]);
  });

  it("treats zero as a number, not as a missing answer", async () => {
    h.rpc = () => ({ data: 0, error: null });
    expect(await (await call("?jobFunctionPill=Astronaut")).json()).toEqual({ ok: true, count: 0 });
  });
});

describe("count route: the answers that are not a number", () => {
  it("says `not-deployed` when the pill function is missing, and carries no count", async () => {
    h.rpc = () => ({
      data: null,
      error: { code: "PGRST202", message: "Could not find the function public.jobs_matching_job_function_pill_count" },
    });
    const res = await call("?jobFunctionPill=Backend+Engineer");
    const body: any = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: false, error: "not-deployed" });
    expect(body.count).toBeUndefined();
  });

  it("says `timeout` when the function's own statement_timeout fires", async () => {
    h.rpc = () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
    expect(await (await call("?jobFunctionPill=Backend+Engineer")).json()).toEqual({ ok: false, error: "timeout" });
  });

  it("says `timeout` when the route's own 900ms race wins", async () => {
    vi.useFakeTimers();
    h.rpc = () => new Promise(() => {});
    const pending = call("?jobFunctionPill=Backend+Engineer");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await (await pending).json()).toEqual({ ok: false, error: "timeout" });
  });

  it("answers 404 with the flag off, before counting anything", async () => {
    h.env = {};
    h.rpc = () => ({ data: 2385, error: null });
    const res = await call("?jobFunctionPill=Backend+Engineer");
    expect(res.status).toBe(404);
    expect(h.calls).toHaveLength(0);
  });
});
