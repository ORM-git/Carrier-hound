/**
 * The cache must not outlive a test (22 Dec 2026).
 *
 * `getSupabaseAdminClient` memoises one client per resolved url and key at module level, and a vitest worker reuses its
 * process across files. A client built under one file's mocked `@supabase/supabase-js` was therefore handed to the next
 * file that asked for one: `deadlineFallbackOpenRows` asserted its own `job-1..job-5` and got another file's ids.
 *
 * `tests/setup.ts` clears the cache after every test. This file is the proof, and it deliberately does NOT reset the
 * cache itself: the first cell seeds a client, the second requires that the setup left none behind. Remove the reset
 * from the setup and the second cell fails with `created.count` at 0, because it is handed the first cell's client.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const created = vi.hoisted(() => ({ count: 0 }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    created.count += 1;
    return { id: created.count, from: () => ({}), auth: {} } as any;
  },
}));

import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";

beforeEach(() => {
  created.count = 0;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "isolation-key";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://isolation.supabase.co";
});

describe("the shared setup scopes the admin client cache to one test", () => {
  it("seeds a cached client", () => {
    const seeded = getSupabaseAdminClient(undefined, true);
    expect(seeded).toBeTruthy();
    expect(created.count, "one client built for this test").toBe(1);
  });

  it("starts the next test with no client left over from the previous one", () => {
    const fresh = getSupabaseAdminClient(undefined, true);
    expect(fresh).toBeTruthy();
    expect(created.count, "a new client was built, not the previous test's").toBe(1);
  });
});
