import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeAll } from "vitest";

// A search query can return a row with no posting date (main, 28 Dec 2026). The recommended feed was fixed first
// (#3972: placement and label read `posted_at ?? null`), and it could not show the defect because its rows are
// ranked from a dated window. Search can, so this is the surface where it is visible: a job nobody gave a posting
// date to was placed and labelled by OUR clock (`posted_at || created_at`) inside a list ordered by the employer's.
//
// This card does not decide whether undated rows should be reachable at all. It only makes sure that when one is
// shown, its date is not a claim about a clock it did not come from.

const ROWS = [
  {
    id: "dated-1", title: "Support Engineer", company: "Acme", category: "customer-support",
    posted_at: "2026-12-18T00:00:00.000Z", created_at: "2026-12-18T00:00:00.000Z",
    verified: true, is_active: true, status: "active",
  },
  {
    // No posting date at all. `created_at` is when we first saw it - our clock, not the employer's.
    id: "undated-1", title: "Support Engineer", company: "Acme", category: "customer-support",
    posted_at: null, created_at: "2026-12-27T00:00:00.000Z",
    verified: true, is_active: true, status: "active",
  },
];

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (res: any, rej: any) =>
            Promise.resolve({ data: ROWS, count: ROWS.length, error: null }).then(res, rej);
        }
        if (prop === "select") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u-reader" } }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

const plan = vi.hoisted(() => ({ isPro: true }));
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: async () => ({ isPro: plan.isPro }),
  getServerEntitlementOrNull: async () => ({ isPro: plan.isPro }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

const rows = async (isPro: boolean) => {
  plan.isPro = isPro;
  const res = await search(new Request("https://x.test/api/jobs/search?pageSize=10", { headers: { Authorization: "Bearer tok" } }));
  expect(res.status).toBe(200);
  const body: any = await res.json();
  return new Map<string, any>((body.jobs ?? []).map((j: any) => [String(j.id), j] as [string, any]));
};

describe("a search row with no posting date carries no posting clock", () => {
  for (const [label, isPro] of [["Pro", true], ["Free", false]] as Array<[string, boolean]>) {
    it(`${label}: the undated row is placed and labelled by nothing, the dated row keeps its own clock`, async () => {
      const byId = await rows(isPro);
      const undated = byId.get("undated-1");
      const dated = byId.get("dated-1");
      expect(undated, "the fixture stopped reaching the response").toBeTruthy();
      // The wire field anything downstream places the row by.
      expect(undated.postedAt ?? null, "an undated row carried our clock as its posting date").toBeNull();
      // And the label the card prints: the wording this codebase already uses for a missing posting date.
      expect(undated.date, "an undated row was labelled with our clock").toBe("Recently");
      // The dated row is untouched, both ways.
      expect(dated.postedAt).toBe("2026-12-18T00:00:00.000Z");
      expect(dated.date).not.toBe("Recently");
    }, 60000);
  }
});

describe("no row shape in this file may put another clock behind posted_at", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/jobs/search/route.ts"), "utf8");

  it("has no display field that falls back to created_at or first_seen_at", () => {
    // The defect's shape, not a string ban: a postedAt or a printed date reading `posted_at || something`.
    const display = src
      .split("\n")
      .filter((line) => /postedAt:\s*\S*posted_at\s*\|\|/.test(line) || /date:\s*formatPostedDate\([^)]*posted_at\s*\|\|/.test(line));
    expect(display, `a row shape reintroduced the fallback:\n${display.join("\n")}`).toEqual([]);
  });

  it("and the only posted_at fallbacks left are the three named, none of them display", () => {
    // A pinned inventory rather than a count: a new one cannot appear quietly, and these two cannot grow a sibling.
    const remaining = src.split("\n").map((l, i) => [i + 1, l.trim()] as const).filter(([, l]) => /posted_at\s*\|\|/.test(l));
    expect(remaining.map(([, l]) => l)).toEqual([
      // A cursor field coerced to null, not a fallback to another clock: undefined and null are the same absence here.
      "posted_at: lastRawItem.posted_at || null,",
      // The relevance tie-break inside the search ranking: it ORDERS equal-relevance rows, it does not print one.
      "const timeA = new Date(a.posted_at || a.created_at || 0).getTime();",
      "const timeB = new Date(b.posted_at || b.created_at || 0).getTime();",
    ]);
  });

  it("and the recommended route, fixed first in #3972, is pinned at none at all", () => {
    // The same cell on the other file path. It is pinned at empty rather than omitted, so the guard covers the file
    // this card did not touch: if the fallback ever comes back to the recommended feed, this fails rather than
    // leaving #3972's fix to be re-discovered by a reader noticing a date.
    const rec = readFileSync(join(process.cwd(), "src/app/api/jobs/recommended/route.ts"), "utf8");
    const remaining = rec
      .split("\n")
      .map((l, i) => [i + 1, l.trim()] as const)
      .filter(([, l]) => /posted_at\s*\|\|/.test(l));
    expect(remaining.map(([, l]) => l), "the recommended feed grew a posted_at fallback back").toEqual([]);
  });
});
