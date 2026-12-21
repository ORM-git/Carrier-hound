import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";

// The two globals the suites share, reset between tests.
//
// 34 test files set `globalThis.__mockSupabaseClient` and several install `globalThis.caches`, and nothing reset
// either one: a file that sets a global and then fails - or simply finishes - leaves it in place for the next file the
// same worker picks up. The live evidence (21 Dec): `deadlineFallbackOpenRows` asserted its open rows were
// `job-1..job-5` and got `job-5..job-9`, ids from a fixture that is not its own, in a file whose fixture stops at
// `job-8`. Two lanes saw it on two PRs at once and both passed locally, which is what a leak between files looks like
// from outside.
//
// The value captured here is restored rather than deleted, because a file that installs a global at module scope -
// outside any beforeEach - still expects it after each of its tests.
const INITIAL_MOCK_CLIENT = (globalThis as any).__mockSupabaseClient;
const INITIAL_CACHES = (globalThis as any).caches;

afterEach(() => {
  if (INITIAL_MOCK_CLIENT === undefined) delete (globalThis as any).__mockSupabaseClient;
  else (globalThis as any).__mockSupabaseClient = INITIAL_MOCK_CLIENT;
  if (INITIAL_CACHES === undefined) delete (globalThis as any).caches;
  else (globalThis as any).caches = INITIAL_CACHES;
});
