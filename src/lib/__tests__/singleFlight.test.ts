import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { singleFlight, singleFlightPending } from "@/lib/cache/singleFlight";

// BE sheet rank 78 (cache stampede / request coalescing).

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("singleFlight (per-call pass-through, nothing shared across requests)", () => {
  it("runs the loader for every caller, even concurrent ones on the same key", async () => {
    let calls = 0;
    const loader = async () => ++calls;
    const results = await Promise.all([singleFlight("same", loader), singleFlight("same", loader), singleFlight("same", loader)]);
    expect(calls).toBe(3);
    expect(results).toEqual([1, 2, 3]);
    expect(singleFlightPending()).toBe(0);
  });

  it("a pending loader is not reused by a later caller", async () => {
    const d = deferred<number>();
    let calls = 0;
    const p1 = singleFlight("k", () => (calls++, d.promise));
    const p2 = singleFlight("k", async () => (calls++, 2));
    expect(calls).toBe(2);
    expect(await p2).toBe(2);
    d.resolve(1);
    expect(await p1).toBe(1);
  });

  it("a failed loader rejects only its own caller and the next call starts fresh", async () => {
    await expect(singleFlight("boom", async () => { throw new Error("nope"); })).rejects.toThrow("nope");
    expect(await singleFlight("boom", async () => 7)).toBe(7);
  });

  it("a synchronous throw becomes a rejection", async () => {
    await expect(singleFlight("sync-throw", () => { throw new Error("sync"); })).rejects.toThrow("sync");
  });

  it("holds no module-level promise store", () => {
    const src = readFileSync(join(__dirname, "..", "cache", "singleFlight.ts"), "utf8");
    expect(src).not.toMatch(/new Map|inflight/);
  });
});

describe("singleFlight adoption on the shared TTL-miss paths", () => {
  const ROOT = join(__dirname, "..", "..", "..");
  const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

  it("getAllActiveJobs coalesces its cache-miss load and keeps the TTL fast path", () => {
    const src = read("src/lib/jobs/service.ts");
    expect(src).toContain('import { singleFlight } from "@/lib/cache/singleFlight";');
    expect(src).toContain('return singleFlight("jobs:getAllActiveJobs", loadAllActiveJobs);');
    const a = src.indexOf("export async function getAllActiveJobs");
    const b = src.indexOf("async function loadAllActiveJobs");
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
    const wrapper = src.slice(a, b);
    expect(wrapper).toContain("cachedAllActiveJobs && now - cacheTimestamp < CACHE_TTL_MS");
    // the loader still owns the cache write
    const loader = src.slice(b, b + 4000);
    expect(loader).toContain("cachedAllActiveJobs = mapped;");
  });

  it("radar GET coalesces the aggregation and each caller still builds its own response", () => {
    const src = read("src/app/api/radar/route.ts");
    expect(src).toContain('import { singleFlight } from "@/lib/cache/singleFlight";');
    expect(src).toContain('singleFlight("radar:aggregate", async () => {');
    expect(src).toContain("await computeRadarPayload(supabase, Date.now())");
    const get = src.slice(src.indexOf("export async function GET"));
    // HIT path, MISS path and the 500 catch stay in GET
    expect(get).toContain("'X-Cache': 'HIT'");
    expect(get).toContain("'X-Cache': 'MISS'");
    expect(get).toContain("{ status: 500 }");
    // the aggregation (and its memoryCache write) lives in the coalesced function
    const compute = src.slice(
      src.indexOf("async function computeRadarPayload"),
      src.indexOf("export async function GET")
    );
    expect(compute).toContain("memoryCache = {");
    // The radar's freshness stamp must still come from the newest completed ingest. Since 26 Dec that read lives in
    // the shared module - one definition for the radar gate and the facet snapshot - so the pin follows the seam
    // instead of the file it used to sit in. Deleting it would let the aggregate date itself from anything.
    expect(read("src/lib/jobs/radarAggregate.ts")).toContain(
      'import { newestCompletedIngest } from "@/lib/jobs/ingestFreshness"'
    );
    expect(read("src/lib/jobs/ingestFreshness.ts")).toContain("from('ingest_runs')");
  });
});
