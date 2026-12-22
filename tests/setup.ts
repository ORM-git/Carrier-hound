import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { _resetSupabaseAdminClientCache } from "@/lib/ai/adminClientCache";

// The two globals the suites share, reset between tests.
//
// 34 test files set `globalThis.__mockSupabaseClient` and several install `globalThis.caches`, and nothing reset
// either one: a file that sets a global and then fails - or simply finishes - leaves it in place for the next file the
// same worker picks up. Resetting them here is cheap insurance and it is what keeps a file's own globals from
// outliving its last test.
//
// What it did NOT explain (corrected 22 Dec): `deadlineFallbackOpenRows` asserting `job-1..job-5` and seeing a
// different first row. That failure was received `job-2..job-6` with five open and three masked - the same eight rows,
// starting one later, so the rule held and the ids moved. No fixture was borrowed, and with vitest's default `forks`
// pool each test file runs in its own process, so no global can cross files in the first place. The cell was pinning
// the fixture's order where the rule is the boundary; that is fixed in the test itself.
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

// The admin client cache is process-lifetime state (22 Dec): `getSupabaseAdminClient` memoises one client per resolved
// url and key, and a vitest worker reuses its process across test files, so a client built under one file's mocked
// `@supabase/supabase-js` was handed to the next file that called it - the same leak the two globals above describe,
// one level down. Scoped to the test here rather than in a single file, because every module-level cache in this
// codebase has the property and the next one should not have to rediscover it.
afterEach(() => {
  _resetSupabaseAdminClientCache();
});
