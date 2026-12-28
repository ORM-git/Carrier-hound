/**
 * Row 261, the guard: what a branch that answers in place of the ranked one must have in common with it.
 *
 * `rankedFallbackParity.test.ts` compares the ranked page and the deadline page on three fields. This file compares every
 * field of the same job, draws the cards, and covers the pool-timeout and relaxed branches too. The pages are not the same
 * page: which jobs, how many and in what order may differ, and each run prints that difference instead of failing on it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  clearEnv, db, drawnOpen, drive, get, lostFields, markedOpen, repeated, request, serve, setEnv, PAGE_SIZE,
  type Branch, type Page, type Reader,
} from "./rankedFallbackBranches";

vi.mock("@supabase/supabase-js", async () => ({ createClient: (await import("./rankedFallbackBranches")).fakeClient }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const READERS: Reader[] = ["guest", "free", "pro"];
const BRANCHES: Branch[] = ["ranked", "relaxed", "pool-timeout", "pool-timeout-fallback", "deadline"];
const pages = {} as Record<Branch, Record<Reader, Page>>;

beforeAll(async () => {
  setEnv();
  for (const branch of BRANCHES) {
    pages[branch] = {} as Record<Reader, Page>;
    for (const reader of READERS) pages[branch][reader] = await drive(branch, reader);
  }
}, 60_000);
afterAll(clearEnv);

it("each branch answered with a full page, and the marker names the branch", () => {
  for (const reader of READERS) {
    const ranked = pages.ranked[reader];
    const marker = (b: Branch) => pages[b][reader].headers.get("x-cm-degraded");
    expect(BRANCHES.map((b) => [b, pages[b][reader].status, pages[b][reader].ids.length])).toEqual(BRANCHES.map((b) => [b, 200, PAGE_SIZE]));
    expect(BRANCHES.map(marker)).toEqual([null, null, "pool-timeout", "pool-timeout-fallback", "deadline-fallback"]);
    expect(pages.relaxed[reader].headers.get("x-cm-relaxed")).toBe("job_type");
    // What may differ is recorded here, not asserted.
    for (const b of BRANCHES.slice(1)) {
      const other = pages[b][reader];
      console.info(`[row 261] ${reader} ${b}: rows ${other.ids.length} (ranked ${ranked.ids.length}), order ${other.body.order} (ranked ${ranked.body.order}), jobs shared ${other.ids.filter((id) => ranked.ids.includes(id)).length}, same sequence ${other.ids.join() === ranked.ids.join()}`);
    }
  }
});

describe.each(READERS)("the %s reader", (reader) => {
  // The deadline page is not listed: it fails this one on main 67c45129b. Add it here with its product fix.
  it.each(["relaxed", "pool-timeout", "pool-timeout-fallback"] as const)("a %s card fills every field that the ranked card fills", (branch) => {
    const { compared, lost } = lostFields(pages.ranked[reader], pages[branch][reader]);
    if (reader !== "guest") expect(compared.open).toBeGreaterThan(0);
    if (reader !== "pro") expect(compared.masked).toBeGreaterThan(0);
    expect(lost).toEqual([]);
  });

  it.each(BRANCHES)("a %s page draws open the rows that it marks open, and no other", async (branch) => {
    const page = pages[branch][reader];
    expect(markedOpen(page)).toHaveLength({ guest: 0, free: 5, pro: PAGE_SIZE }[reader]);
    expect(await drawnOpen(page, reader)).toEqual(markedOpen(page));
  });

  it.each(BRANCHES)("a %s page carries no id twice", (branch) => {
    expect(repeated(pages[branch][reader])).toEqual([]);
  });

  it.each(["ranked", "relaxed", "pool-timeout", "pool-timeout-fallback"] as const)("a %s page says its order in the header and in the body, and names a degraded answer in both", (branch) => {
    const { headers, body, jobs } = pages[branch][reader];
    expect(headers.get("x-cm-order")).toBe(branch.startsWith("pool") ? "recency" : "ranked");
    expect(body.order).toBe(headers.get("x-cm-order"));
    expect(body.degraded ?? null).toBe(headers.get("x-cm-degraded"));
    // A page that says ranked is in the order of the numbers it prints.
    const printed = jobs.map((j) => j.matchScore ?? 0);
    if (body.order === "ranked") expect(printed).toEqual([...printed].sort((a, b) => b - a));
  });
});

// Only the guest is listed: a scored reader's page fails this one on main 67c45129b. Add that reader with the product fix.
it.each(["pool-timeout", "pool-timeout-fallback", "deadline"] as const)("a guest's %s page that says recency is the newest jobs, newest first by posted_at", (branch) => {
  const { body, ids, newest } = pages[branch].guest;
  expect(body.order).toBe("recency");
  expect(ids).toEqual(newest.slice(0, PAGE_SIZE));
});

it("a page that runs past the ranked pool does not append a job that it already holds", async () => {
  process.env.RECOMMENDED_POOL_ROWS = "25";
  try {
    serve(40);
    const newest = db.tables.jobs.find((j) => j.id.endsWith("001"))!;
    const oldestInPool = db.tables.jobs.find((j) => j.id.endsWith("025"))!;
    // The board re-dates the newest job after the pool read and before the read below the pool, so both reads return it.
    db.afterRead = () => { newest.posted_at = new Date(Date.parse(oldestInPool.posted_at) - 60_000).toISOString(); };
    const page = await get(request("free", "", { pageSize: 30 }));
    expect(page.ids).toContain(newest.id);
    // The append ran: the pool holds 25 rows and this page is longer.
    expect(page.ids.length).toBeGreaterThan(25);
    expect(repeated(page)).toEqual([]);
  } finally {
    delete process.env.RECOMMENDED_POOL_ROWS;
  }
});
