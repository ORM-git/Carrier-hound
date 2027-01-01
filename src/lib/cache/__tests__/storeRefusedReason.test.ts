/**
 * `store-refused` used to be one word for five different causes: an adapter that was never configured, a bad token, a
 * non-200, a Redis error body, and a store that simply answered something other than OK. Measured live on build
 * c1fc0226fc6d it was refused on four reads out of four and nothing anywhere said which. These cells pin the desc.
 */
import { describe, it, expect } from "vitest";
import { signedInRowsCache, SEARCH_ROWS_SCHEMA_VERSION, SIGNED_IN_CACHE_FLAG } from "../sharedResponseCache";
import { getRedis, _resetRedisFailureForTests } from "../redis";

const req = () => new Request("https://careermonke.com/api/jobs/search?limit=25&eligibility=off");
const env = (name: string) => (name === SIGNED_IN_CACHE_FLAG ? "true" : name === "RANKING_POOL_VERSION" ? "v1" : undefined);
const entry = {
  rows: Array.from({ length: 25 }, (_, i) => ({ id: i })),
  hasNextPage: true,
  nextCursor: "c",
  approximateTotalCount: 100,
  totalCountScope: "exact",
  pageSize: 25,
  schemaVersion: SEARCH_ROWS_SCHEMA_VERSION,
} as any;

async function runStore(redis: any): Promise<string[]> {
  const states: string[] = [];
  const cache = await signedInRowsCache(req(), env, { tier: "free", eligibilityActive: false }, {
    redis,
    now: () => 1_000,
    onState: (s) => states.push(s),
  });
  await cache.store(entry);
  return states;
}

describe("a refused store says which refusal it was", () => {
  it("names a disabled adapter instead of the bare word, and says which variable it is missing", async () => {
    // "adapter-noop" covered no URL, no token, neither, and one-of-the-two. The signed-in rows cache went dead under that
    // one word and narrowing it took an hour (main, 1 Jan 2027), so the desc now carries the variable's name.
    _resetRedisFailureForTests();
    const states = await runStore(getRedis({}));
    expect(states[states.length - 1]).toContain("store-refused-missing-UPSTASH_REDIS_REST_URL");
  });

  it("carries the store's own answer when the adapter is configured but the write fails", async () => {
    _resetRedisFailureForTests();
    const redis = getRedis({
      url: "https://example.upstash.io",
      token: "t",
      fetchImpl: async () => new Response("nope", { status: 500 }),
    });
    const states = await runStore(redis);
    const last = states[states.length - 1];
    expect(last).toContain("store-refused-redis-HTTP-500");
    // A header value cannot carry the characters that would break server-timing.
    expect(last).not.toMatch(/[";,|:]/);
  });

  it("keeps the miss reason it already knew instead of overwriting it", async () => {
    _resetRedisFailureForTests();
    const redis = getRedis({
      url: "https://example.upstash.io",
      token: "t",
      fetchImpl: async (_url: string, init?: RequestInit) => {
        // The command is in the body since 29 Dec 2026, so this branches on the command rather than on the url.
        const args = JSON.parse(String(init?.body ?? "[]")) as unknown[];
        if (args[0] === "GET") return new Response(JSON.stringify({ result: null }), { status: 200 });
        return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
      },
    });
    const states = await runStore(redis);
    expect(states[states.length - 1]).toBe("miss-stored");
  });
});

describe("the desc survives the one sanitiser every mark passes through", () => {
  it("the cause is still readable on the wire, not glued to the word before it", async () => {
    const { appendServerTiming } = await import("@/lib/observability/serverTiming");
    _resetRedisFailureForTests();
    const states = await runStore(getRedis({
      url: "https://example.upstash.io",
      token: "t",
      fetchImpl: async () => new Response("nope", { status: 401 }),
    }));
    // `appendServerTiming` drops everything outside [A-Za-z0-9 _.-] from a desc, so a state built with `:` or `|`
    // would reach the wire with its separators deleted and the cause fused to the previous word.
    const res = appendServerTiming(new Response("{}"), "rowscache", 12, states[states.length - 1]);
    const wire = res.headers.get("Server-Timing") ?? "";
    expect(wire).toContain('desc="store-refused-redis-HTTP-401"');
  });
});
