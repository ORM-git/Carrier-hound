import { describe, expect, it } from "vitest";
import type { RedisAdapter } from "@/lib/cache/redis";
import { SEARCH_RESPONSE_SCHEMA_VERSION, SHARED_RESPONSE_CACHE_FLAG, sharedSearchCache } from "../sharedResponseCache";

// A hit used to be rebuilt from the body plus two headers, so every diagnostic the route set on a fresh answer
// disappeared on exactly the responses most likely to be seen by a lot of readers: a cached body said nothing
// relaxed and nothing degraded because the evidence had been dropped, and X-CM-Request-ID vanishing made a hit
// untraceable. These pin the two halves: what is replayed, and what is deliberately not.

function mem(): RedisAdapter & { data: Map<string, string> } {
  const data = new Map<string, string>();
  const r = {
    data,
    async get(k: string) { return data.get(k) ?? null; },
    async set(k: string, v: string) { data.set(k, v); return true; },
    async del() { return true; }, async incr() { return 1; }, isEnabled: () => true,
  };
  return r;
}
const ON = { [SHARED_RESPONSE_CACHE_FLAG]: "true", RANKING_POOL_VERSION: "wave-1" } as Record<string, string>;
const envOf = (e: Record<string, string>) => (n: string) => e[n];
const req = () => new Request("https://x.test/api/jobs/recommended?pageSize=25");
const BODY = JSON.stringify({ jobs: [{ id: "a", matchScore: null }], isPro: false, relaxed: { rungs: ["job_type"], labels: ["Job type"] } });
const opts = { route: "/api/jobs/recommended" };
const schemaVersion = SEARCH_RESPONSE_SCHEMA_VERSION;

const freshHeaders = {
  "content-type": "application/json",
  "x-cm-relaxed": "job_type",
  "x-cm-degraded": "pool_timeout",
  "x-cm-windowed": "30",
  "X-CM-Request-ID": "origin-request-1",
  "server-timing": "tier;dur=12",
  "set-cookie": "sid=should-never-be-replayed",
  "cache-control": "no-store",
};

async function storeOne(redis: RedisAdapter, headers: Record<string, string> = freshHeaders) {
  const cache = await sharedSearchCache(req(), envOf(ON), { redis, ...opts });
  await cache.store(new Response(BODY, { headers }));
}

describe("a hit answers like the response it cached", () => {
  it("replays the answer's own diagnostics and the server timings", async () => {
    const redis = mem();
    await storeOne(redis);
    const hit = (await sharedSearchCache(req(), envOf(ON), { redis, ...opts })).hit!;

    expect(hit.headers.get("x-cm-relaxed")).toBe("job_type");
    expect(hit.headers.get("x-cm-degraded")).toBe("pool_timeout");
    expect(hit.headers.get("x-cm-windowed")).toBe("30");
    expect(hit.headers.get("server-timing")).toBe("tier;dur=12");
    expect(hit.headers.get("content-type")).toBe("application/json");
    expect(hit.headers.get("x-cm-shared-cache")).toBe("hit");
    expect(await hit.text()).toBe(BODY);
  });

  it("never replays the transport's headers", async () => {
    const redis = mem();
    await storeOne(redis);
    const hit = (await sharedSearchCache(req(), envOf(ON), { redis, ...opts })).hit!;

    expect(hit.headers.get("set-cookie")).toBeNull();
    expect(hit.headers.get("cache-control")).toBeNull();
    // content-length describes the bytes that were sent, not the ones being sent now.
    expect(hit.headers.get("content-length")).not.toBe("999");
  });

  it("answers with this request's id and keeps the id of the compute behind it", async () => {
    const redis = mem();
    await storeOne(redis);
    const hit = (await sharedSearchCache(req(), envOf(ON), { redis, ...opts })).hit!;

    const id = hit.headers.get("x-cm-request-id");
    expect(id).toBeTruthy();
    expect(id).not.toBe("origin-request-1");
    expect(hit.headers.get("x-cm-cache-origin-request-id")).toBe("origin-request-1");
  });

  it("two hits are not the same request id", async () => {
    const redis = mem();
    await storeOne(redis);
    const a = (await sharedSearchCache(req(), envOf(ON), { redis, ...opts })).hit!;
    const b = (await sharedSearchCache(req(), envOf(ON), { redis, ...opts })).hit!;
    expect(a.headers.get("x-cm-request-id")).not.toBe(b.headers.get("x-cm-request-id"));
  });

  it("an entry written before headers were stored still serves, without inventing them", async () => {
    const redis = mem();
    await storeOne(redis);
    const [k] = Array.from(redis.data.keys());
    const stored = JSON.parse(redis.data.get(k)!);
    delete stored.headers;
    delete stored.originRequestId;
    redis.data.set(k, JSON.stringify(stored));

    const hit = (await sharedSearchCache(req(), envOf(ON), { redis, ...opts })).hit!;
    expect(await hit.text()).toBe(BODY);
    expect(hit.headers.get("x-cm-shared-cache")).toBe("hit");
    expect(hit.headers.get("x-cm-relaxed")).toBeNull();
    expect(hit.headers.get("x-cm-cache-origin-request-id")).toBeNull();
  });

  it("a stored entry cannot dictate the two headers the cache owns", async () => {
    // Precedence, deliberately and not by accident of ordering: whatever an entry holds, a hit is labelled by
    // the cache ("hit"/"stale") and carries a request id minted for this request. Neither name is replayed.
    const redis = mem();
    await storeOne(redis, { "content-type": "application/json", "x-cm-relaxed": "job_type", "x-cm-shared-cache": "stale", "X-CM-Request-ID": "stored-id" });
    const hit = (await sharedSearchCache(req(), envOf(ON), { redis, ...opts })).hit!;

    expect(hit.headers.get("x-cm-shared-cache")).toBe("hit");
    expect(hit.headers.get("x-cm-request-id")).not.toBe("stored-id");
    expect(hit.headers.get("x-cm-relaxed")).toBe("job_type");
  });

  it("the stored entry keeps only the replayable headers", async () => {
    const redis = mem();
    await storeOne(redis);
    const [k] = Array.from(redis.data.keys());
    const stored = JSON.parse(redis.data.get(k)!);
    expect(Object.keys(stored.headers).sort()).toEqual(["server-timing", "x-cm-degraded", "x-cm-relaxed", "x-cm-windowed"]);
    expect(stored.originRequestId).toBe("origin-request-1");
    expect(stored.schemaVersion).toBe(schemaVersion);
  });
});
