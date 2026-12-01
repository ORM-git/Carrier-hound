import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as mod from "../sharedCacheContract";
import { buildCacheKey, CacheKeyError, entryFreshness, missCachePolicy, planInvalidation, ROW73_MATRIX, type CacheKeyInput, type SharedKeyInput } from "../sharedCacheContract";

const shared: SharedKeyInput = { scope: "shared", namespace: "job", subjectId: "j1", inputsHash: "h1", versions: { score: "s9", retriever: "r2", mapping: "m1" }, computedAt: "2026-12-01T09:00:00Z" };
const user: CacheKeyInput = { scope: "user", userId: "u1", prefsHash: "p1", namespace: "ranking", subjectId: "q1", inputsHash: "h1", versions: { score: "s9" }, computedAt: "2026-12-01T09:00:00Z" };
// Redis glob (only '*' is used by the planner) -> anchored regex
const globMatch = (pattern: string, key: string) => new RegExp(`^${pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(key);

describe("key model", () => {
  it("is stable for equal input, regardless of version order or timestamp spelling", () => {
    expect(buildCacheKey(shared)).toBe(buildCacheKey({ ...shared, versions: { mapping: "m1", score: "s9", retriever: "r2" }, computedAt: "2026-12-01T09:00:00.000Z" }));
  });
  it.each([
    ["inputsHash", { inputsHash: "h2" }], ["a version", { versions: { score: "s10", retriever: "r2", mapping: "m1" } }],
    ["computedAt", { computedAt: "2026-12-01T09:00:01Z" }], ["subjectId", { subjectId: "j2" }],
  ])("changes when %s changes", (_, change) => {
    expect(buildCacheKey({ ...shared, ...change })).not.toBe(buildCacheKey(shared));
  });
  it("rejects parts that could break the key grammar", () => {
    expect(() => buildCacheKey({ ...shared, subjectId: "a:b" })).toThrow(/INVALID_KEY_PART/);
    expect(() => buildCacheKey({ ...shared, inputsHash: "*" })).toThrow(/INVALID_KEY_PART/);
    expect(() => buildCacheKey({ ...shared, versions: {} })).toThrow(/INVALID_KEY_PART/);
    expect(() => buildCacheKey({ ...shared, computedAt: "soon" })).toThrow(/INVALID_KEY_PART/);
  });
});

describe("personalization safety", () => {
  it("a shared key cannot carry user or preference input (type level)", () => {
    // @ts-expect-error userId is not allowed on a shared key
    const a: SharedKeyInput = { ...shared, userId: "u1" };
    // @ts-expect-error prefsHash is not allowed on a shared key
    const b: SharedKeyInput = { ...shared, prefsHash: "p1" };
    // @ts-expect-error a user key must name its user
    const c: CacheKeyInput = { ...shared, scope: "user" };
    expect([a, b, c]).toHaveLength(3);
  });
  it("the unsafe fixture builder is rejected at runtime with a named error", () => {
    const unsafe = { ...shared, userId: "u1", prefsHash: "p1" } as unknown as CacheKeyInput;
    expect(() => buildCacheKey(unsafe)).toThrow(CacheKeyError);
    expect(() => buildCacheKey(unsafe)).toThrow(/PERSONALIZED_SHARED_KEY/);
    expect(() => buildCacheKey({ ...user, userId: "" })).toThrow(/INVALID_KEY_PART/);
  });
  it("two users never share a key, and user/prefs pairs cannot spell another user's key", () => {
    const keys = [buildCacheKey(user), buildCacheKey({ ...user, userId: "u2" }), buildCacheKey({ ...user, userId: "u1-p-p1", prefsHash: undefined }), buildCacheKey({ ...user, prefsHash: undefined })];
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("TTL staleness", () => {
  const e = { computedAt: "2026-12-01T09:00:00Z", ttlSeconds: 300 };
  it("uses only caller-supplied timestamps", () => {
    expect(entryFreshness(e, "2026-12-01T09:04:59Z").state).toBe("present");
    expect(entryFreshness(e, "2026-12-01T09:05:00Z").state).toBe("stale");
    expect(entryFreshness(e, "2026-12-01T08:00:00Z").state).toBe("conflicting");
    expect(entryFreshness(e, null).state).toBe("blocked");
    expect(entryFreshness({ ...e, ttlSeconds: 0 }, "2026-12-01T09:00:00Z").state).toBe("unknown");
  });
  it("the module never reads a clock, env or network", () => {
    const src = readFileSync(join(__dirname, "../sharedCacheContract.ts"), "utf8");
    expect(src).not.toMatch(/Date\.now|new Date\(\)|performance\.now|process\.env|fetch\(|^import /m);
  });
});

describe("invalidation planner", () => {
  const plan = planInvalidation([
    { type: "job_update", jobId: "j1" }, { type: "job_expiry", jobId: "j1" }, { type: "profile_change", userId: "u1" },
    { type: "mapping_version_bump", mappingVersion: "m2" }, { type: "bogus" } as never, { type: "profile_change", userId: "" },
  ]);
  it("is DRY_RUN_ONLY and maps each event to key patterns with reasons", () => {
    expect(plan.mode).toBe("DRY_RUN_ONLY");
    expect(plan.steps.map((s) => [s.event, s.action, s.pattern])).toEqual([
      [0, "would_invalidate", "cc:v1:job:*:p-*:j1:*"], [0, "superseded_by_new_key", "cc:v1:ranking:*"],
      [1, "would_invalidate", "cc:v1:job:*:p-*:j1:*"], [1, "would_invalidate", "cc:v1:ranking:*"],
      [2, "would_invalidate", "cc:v1:*:u-u1:p-*"], [3, "superseded_by_new_key", "cc:v1:*"],
      [4, "unknown", null], [5, "unknown", null],
    ]);
    expect(plan.steps.every((s) => s.reason.length > 0)).toBe(true);
  });
  it("patterns hit the right keys and spare others", () => {
    const profile = plan.steps.find((s) => s.type === "profile_change")!.pattern!;
    expect(globMatch(profile, buildCacheKey(user))).toBe(true);
    expect(globMatch(profile, buildCacheKey({ ...user, prefsHash: undefined }))).toBe(true);
    expect(globMatch(profile, buildCacheKey({ ...user, userId: "u10" }))).toBe(false);
    expect(globMatch(profile, buildCacheKey(shared))).toBe(false);
    const job = plan.steps[0].pattern!;
    expect(globMatch(job, buildCacheKey(shared))).toBe(true);
    expect(globMatch(job, buildCacheKey({ ...shared, subjectId: "j10" }))).toBe(false);
  });
});

describe("negative caching", () => {
  it("returns unknown when the source rule is not stated", () => {
    expect(missCachePolicy(null)).toMatchObject({ state: "unknown", cacheMiss: null });
    expect(missCachePolicy({ source: "jobs_api" } as never)).toMatchObject({ state: "unknown" });
    expect(missCachePolicy({ source: "jobs_api", cacheMisses: true })).toMatchObject({ state: "unknown", cacheMiss: null });
  });
  it("follows a stated rule", () => {
    expect(missCachePolicy({ source: "jobs_api", cacheMisses: false })).toMatchObject({ state: "present", cacheMiss: false });
    expect(missCachePolicy({ source: "jobs_api", cacheMisses: true, missTtlSeconds: 30 })).toMatchObject({ state: "present", cacheMiss: true, missTtlSeconds: 30 });
  });
});

describe("storage-choice artifact, matrix and negative control", () => {
  const doc = readFileSync(join(__dirname, "../../../../docs/proposed/shared_cache_schema.md"), "utf8");
  it("names cost, credential and observability questions and picks nothing", () => {
    for (const option of ["Upstash", "Self-hosted Redis", "Stay in-memory"]) expect(doc).toContain(option);
    for (const q of ["Cost", "Credential", "Region/latency", "Observability", "Unblocks"]) expect(doc).toContain(q);
    expect(doc).toMatch(/No option is chosen/);
    expect(doc).not.toMatch(/\b(we choose|chosen option|recommended option)\b/i);
  });
  it("matrix names activation needs and unproven live behaviour without closing row 73", () => {
    expect(ROW73_MATRIX.closeout).toBe("Partial");
    expect(ROW73_MATRIX.activationNeeds.join(" ")).toMatch(/storage choice.*credential.*route wiring/);
    expect(ROW73_MATRIX.unprovenLive).toContain("latency improvement");
  });
  it("no key, plan or result counts as live cache, latency or activation evidence", () => {
    const outs = [entryFreshness({ computedAt: "2026-12-01T09:00:00Z", ttlSeconds: 60 }, "2026-12-01T09:00:10Z"), planInvalidation([{ type: "job_update", jobId: "j1" }]), missCachePolicy({ source: "x", cacheMisses: false }), ROW73_MATRIX];
    for (const o of outs) expect(o.claim).toBe("contract_only");
    expect(Object.keys(mod).filter((k) => /connect|activate|provision|getRedis|set$|del$/i.test(k))).toEqual([]);
  });
});
