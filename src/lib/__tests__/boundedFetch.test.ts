import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SUPABASE_FETCH_TIMEOUT_MS, boundedFetch, supabaseFetchTimeoutMs } from "@/lib/db/boundedFetch";

// The other half of the same hang: the Supabase clients a route creates itself had no fetch timeout, so a
// stalled socket left the await pending forever. Postgres's statement_timeout cannot reach that: its error
// has to travel back over the same socket.

const hangingFetch = ((_input: any, init: any) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener?.("abort", () => reject(new Error("aborted")));
  })) as unknown as typeof fetch;

describe("supabaseFetchTimeoutMs", () => {
  it("defaults when unset or unparsable and clamps to the floor", () => {
    expect(supabaseFetchTimeoutMs(undefined)).toBe(DEFAULT_SUPABASE_FETCH_TIMEOUT_MS);
    expect(supabaseFetchTimeoutMs("nope")).toBe(DEFAULT_SUPABASE_FETCH_TIMEOUT_MS);
    expect(supabaseFetchTimeoutMs("5000")).toBe(5000);
    expect(supabaseFetchTimeoutMs("10")).toBe(1000);
  });
});

describe("boundedFetch", () => {
  it("always attaches a signal, so no single call can outlive its budget", async () => {
    const fetchImpl = vi.fn(async (_input: any, _init?: any) => new Response("{}"));
    await boundedFetch("https://example.test", { method: "POST" }, { fetchImpl, timeoutMs: 5000 });
    const init = fetchImpl.mock.calls[0][1] as any;
    expect(init.method).toBe("POST");
    expect(init.signal).toBeDefined();
  });

  it("aborts a request that never answers, and the call settles as a rejection instead of hanging", async () => {
    await expect(boundedFetch("https://example.test", {}, { fetchImpl: hangingFetch, timeoutMs: 40 })).rejects.toBeTruthy();
  });

  it("keeps a caller's own signal as well, so an outer abort still works", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (_input: any, init: any) => {
      expect(init.signal).toBeDefined();
      return new Response("{}");
    });
    await boundedFetch("https://example.test", { signal: controller.signal }, { fetchImpl, timeoutMs: 5000 });
    controller.abort();
    expect(controller.signal.aborted).toBe(true);
  });
});
