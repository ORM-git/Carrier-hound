import { describe, expect, it } from "vitest";

// The reset in tests/setup.ts, proven from the only place a single file can see it: a global set in one test must not
// be there in the next. Before the reset, a file that set `__mockSupabaseClient` and never cleared it left it for the
// next file in the same worker - which is how `deadlineFallbackOpenRows` came to assert against another file's rows
// (`job-5..job-9` where its own fixture stops at `job-8`).
describe("globals do not survive a test", () => {
  it("sets both globals", () => {
    (globalThis as any).__mockSupabaseClient = { leaked: true };
    (globalThis as any).caches = { leaked: true };
    expect((globalThis as any).__mockSupabaseClient).toEqual({ leaked: true });
    expect((globalThis as any).caches).toEqual({ leaked: true });
  });

  it("and neither one is here in the next test", () => {
    expect((globalThis as any).__mockSupabaseClient).toBeUndefined();
    expect((globalThis as any).caches).toBeUndefined();
  });
});
