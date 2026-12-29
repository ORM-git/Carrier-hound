/**
 * 28 Dec 2026: four identical signed-in requests came back `rowscache;desc="miss-stored"` every time, GETs of 6-15 ms,
 * and the same kind of read had hit three times an hour earlier. Two things could produce that and the answer could not
 * tell them apart: the store's own boolean was thrown away, and a stored entry refused for its age (a writer whose clock
 * is ahead of the reader's makes the age negative) reported the same word as a key that was never written.
 *
 * These cells pin the diagnostic. They do NOT change the rules: the age check is still a refusal, and a future-dated
 * entry is still not served. What changes is that the answer now says which refusal it was.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_AGE_SECONDS,
  readValue,
  readValueDiagnostic,
  signedInRowsCache,
  type RowsEntry,
} from "@/lib/cache/sharedResponseCache";

const want = { tier: "free" as const, dataVersion: "dv1", schemaVersion: "search-rows-v1" };
const stored = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ ...want, storedAt: 1_000, body: JSON.stringify({ rows: [] }), ...over });

describe("a read says why it was empty", () => {
  it("an absent key is absent, not a refusal", () => {
    expect(readValueDiagnostic(null, want, 1_000)).toEqual({ body: null, reason: "absent" });
  });

  it("an entry written for another version says so", () => {
    expect(readValueDiagnostic(stored({ dataVersion: "dv0" }), want, 1_000)).toMatchObject({ body: null, reason: "version" });
    expect(readValueDiagnostic(stored({ schemaVersion: "old" }), want, 1_000)).toMatchObject({ body: null, reason: "version" });
    expect(readValueDiagnostic(stored({ tier: "pro" }), want, 1_000)).toMatchObject({ body: null, reason: "version" });
  });

  it("an entry from the future reports the skew that refused it, and is still refused", () => {
    // Written by an isolate 40 ms ahead of this one: the age is negative, which the cache refuses - unchanged here.
    const r = readValueDiagnostic(stored({ storedAt: 1_040 }), want, 1_000);
    expect(r).toEqual({ body: null, reason: "age-future", ageMs: -40 });
    // The rule itself is untouched: readValue still answers null for exactly this entry.
    expect(readValue(stored({ storedAt: 1_040 }), want, 1_000)).toBeNull();
  });

  it("an entry past the hard max age says it is stale, and is still refused", () => {
    const now = 1_000 + MAX_AGE_SECONDS * 1_000 + 1;
    expect(readValueDiagnostic(stored(), want, now)).toMatchObject({ body: null, reason: "age-stale" });
    expect(readValue(stored(), want, now)).toBeNull();
  });

  it("an unparseable value is named rather than called a miss", () => {
    expect(readValueDiagnostic("{not json", want, 1_000)).toEqual({ body: null, reason: "parse" });
  });

  it("a good entry still reads, with the same body readValue returned", () => {
    const raw = stored();
    expect(readValueDiagnostic(raw, want, 1_000)).toEqual({ body: JSON.stringify({ rows: [] }) });
    expect(readValue(raw, want, 1_000)).toBe(JSON.stringify({ rows: [] }));
  });
});

describe("a store says whether the store took it", () => {
  const page = (): RowsEntry => ({
    rows: [{ id: "a" }],
    hasNextPage: true,
    nextCursor: null,
    approximateTotalCount: 1,
    totalCountScope: "exact",
    pageSize: 1,
  });
  const env = (name: string) =>
    name === "SIGNED_IN_SHARED_CACHE_ENABLED" ? "true" : name === "RANKING_POOL_VERSION" ? "dv1" : undefined;

  const run = async (setResult: boolean) => {
    const states: string[] = [];
    const redis = {
      get: async () => null,
      set: async () => setResult,
      del: async () => true,
      incr: async () => 1,
      runScript: async () => null,
      isEnabled: () => true,
    } as any;
    const cache = await signedInRowsCache(
      new Request("https://careermonke.com/api/jobs/search?limit=25"),
      env,
      { tier: "free", eligibilityActive: false },
      { redis, now: () => 1_000, onState: (s) => states.push(s) },
    );
    await cache.store(page());
    return states;
  };

  it("a write the store accepted is miss-stored", async () => {
    expect(await run(true)).toEqual(["miss", "miss-stored"]);
  });

  it("a write the store refused is store-refused, not miss-stored", async () => {
    // Before this change both of these answered `miss-stored`, which is why "it stored and then missed" could not be
    // told apart from "it never stored".
    // The word now carries the cause (28 Dec 2026): the bare "store-refused" covered a disabled adapter, a bad token, a
    // non-200 and a Redis error body alike. The assertion is on the word and its prefix, not on the cause, because this
    // cell's stub adapter is whatever the file wires - the cause itself is pinned in storeRefusedReason.test.ts.
    // Hyphens join the parts, not `|` and `:`: every desc passes through `appendServerTiming`, which deletes anything
    // outside [A-Za-z0-9 _.-], so a colon-separated state reached the wire with its separators gone.
    const states = await run(false);
    expect(states[0]).toBe("miss");
    expect(states[states.length - 1]).toMatch(/^(miss-)?store-refused-[a-z0-9-]+$/);
  });
});
