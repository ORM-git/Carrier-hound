import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyInvalidationCause, buildRankedListKey, CONTRACT_VERSION, decodeRankedListValue, encodeRankedListValue, filterSignature,
  planInvalidation, ROW73_MATRIX, valueMatchesKey, type RankedListKeyInput, type RankedListValue,
} from "../sharedCacheContract";

const input: RankedListKeyInput = {
  userId: "u1", profileVersion: "pv1", poolVersion: "wave-42", scoreRevision: "v9.p", salaryAudience: "pro",
  ladderConfigVersion: "cfg1",
  filters: { countries: ["IN", "US"], remote: true, minSalary: 50000, seniority: null, skills: [] },
};
const value: RankedListValue = {
  contractVersion: CONTRACT_VERSION, jobIds: ["j3", "j1", "j2"], scoredAt: "2026-12-01T09:00:00Z", ttlSeconds: 600,
  // One entry per id, in id order: the tier and the relaxations that a replay needs to reproduce the page.
  provenance: [
    { id: "j3", tier: 0, relaxations: [] },
    { id: "j1", tier: 1, relaxations: ["category"] },
    { id: "j2", tier: 0, relaxations: [] },
  ],
  revisions: { profileVersion: "pv1", filterSignature: filterSignature(input.filters), poolVersion: "wave-42", scoreRevision: "v9.p", salaryAudience: "pro", ladderConfigVersion: "cfg1" },
};

describe("key canonicalization", () => {
  it("filter key order, array order, duplicates and empty filters do not change the key", () => {
    const reordered = { ...input, filters: { skills: undefined, minSalary: 50000, remote: true, countries: ["US", "IN", "US"], seniority: "" } };
    expect(buildRankedListKey(reordered)).toBe(buildRankedListKey(input));
  });
  it.each([
    ["profile version", { profileVersion: "pv2" }], ["filter value", { filters: { ...input.filters, remote: false } }],
    ["filter set member", { filters: { ...input.filters, countries: ["IN"] } }], ["pool version", { poolVersion: "wave-43" }],
    ["score revision", { scoreRevision: "v10.p" }], ["salary audience", { salaryAudience: "free" }], ["user", { userId: "u2" }],
    // Owner, 14 Dec: the ladder's shape is a key part, so a rung, label or pill change misses instead of replaying a
    // page marked by rules that no longer exist.
    ["ladder config version", { ladderConfigVersion: "cfg2" }],
  ])("a changed %s gives a different key", (_, change) => {
    expect(buildRankedListKey({ ...input, ...change })).not.toBe(buildRankedListKey(input));
  });
  it("is exact, not hashed: 1 and \"1\" stay distinct, and glob characters can't leak into the key", () => {
    expect(filterSignature({ a: [1] })).not.toBe(filterSignature({ a: ["1"] }));
    const key = buildRankedListKey({ ...input, filters: { q: "a*b?[c]:d" } });
    expect(key.split(":")).toHaveLength(10);
    expect(key).toContain("cfg-cfg1");
    expect(key).not.toMatch(/[*?[\]]/);
    expect(() => buildRankedListKey({ ...input, poolVersion: "w?" })).toThrow(/INVALID_KEY_PART/);
    expect(() => filterSignature({ n: Number.NaN })).toThrow(/non-finite/);
  });
});

describe("value schema", () => {
  it("round-trips and carries scoredAt plus the revisions used", () => {
    const back = decodeRankedListValue(encodeRankedListValue(value));
    expect(back.state).toBe("present");
    expect(back.value).toEqual(value);
    expect(back.value!.scoredAt).toBe("2026-12-01T09:00:00Z");
    expect(Object.keys(back.value!.revisions).sort()).toEqual(["filterSignature", "ladderConfigVersion", "poolVersion", "profileVersion", "salaryAudience", "scoreRevision"]);
  });
  it("invalid or foreign values are never present", () => {
    expect(() => encodeRankedListValue({ ...value, jobIds: ["j1", "j1"] })).toThrow(/duplicates/);
    expect(decodeRankedListValue(null).state).toBe("unknown");
    expect(decodeRankedListValue("{oops").state).toBe("unknown");
    expect(decodeRankedListValue(JSON.stringify({ ...value, scoredAt: "" })).state).toBe("unknown");
    expect(decodeRankedListValue(JSON.stringify({ ...value, contractVersion: "shared-cache-contract-v0" })).state).toBe("stale");
  });
  it("a value is served only under the key of the same revisions", () => {
    expect(valueMatchesKey(input, value).state).toBe("present");
    expect(valueMatchesKey({ ...input, poolVersion: "wave-43" }, value)).toMatchObject({ state: "conflicting", diff: ["poolVersion"] });
  });
});

describe("invalidation causes", () => {
  it.each([
    [{ type: "profile_change", profileVersion: "pv2" }, ":pv-pv2:"],
    [{ type: "ingestion_wave", poolVersion: "wave-43" }, ":pool-wave-43:"],
    [{ type: "score_revision_bump", scoreRevision: "v10.p" }, ":sr-v10.p:"],
  ] as const)("%o gives a new key; the old entry is unreachable", (cause, newPart) => {
    const r = applyInvalidationCause(input, value, cause);
    expect(r).toMatchObject({ keyChanged: true, effect: "new_key", entry: "unreachable" });
    expect(r.newKey).toContain(newPart);
  });
  it("TTL expiry keeps the key and expires the entry from scoredAt + ttlSeconds", () => {
    expect(applyInvalidationCause(input, value, { type: "ttl_expiry", now: "2026-12-01T09:09:59Z" })).toMatchObject({ keyChanged: false, effect: "expiry", entry: "present" });
    expect(applyInvalidationCause(input, value, { type: "ttl_expiry", now: "2026-12-01T09:10:00Z" })).toMatchObject({ keyChanged: false, effect: "expiry", entry: "stale" });
  });
  it("the dry-run planner covers the ranked-list causes, and the profile pattern hits ranked keys", () => {
    const plan = planInvalidation([{ type: "ingestion_wave", poolVersion: "wave-43" }, { type: "score_revision_bump", scoreRevision: "v10.p" }, { type: "profile_change", userId: "u1" }]);
    expect(plan.mode).toBe("DRY_RUN_ONLY");
    expect(plan.steps.map((s) => [s.action, s.pattern])).toEqual([
      ["superseded_by_new_key", "cc:v1:ranking:*"], ["superseded_by_new_key", "cc:v1:ranking:*"], ["would_invalidate", "cc:v1:*:u-u1:p-*"],
    ]);
    const glob = (p: string) => new RegExp(`^${p.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
    expect(glob("cc:v1:*:u-u1:p-*").test(buildRankedListKey(input))).toBe(true);
    expect(glob("cc:v1:*:u-u1:p-*").test(buildRankedListKey({ ...input, userId: "u10" }))).toBe(false);
  });
});

describe("negative controls and matrix", () => {
  it("no checklist module imports cache/redis, cache/swr or a network/client library", () => {
    const dir = join(__dirname, "..");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
      const src = readFileSync(join(dir, f), "utf8");
      expect(src, f).not.toMatch(/from ["'][^"']*(cache\/redis|cache\/swr|@upstash|ioredis|redis|node-fetch|axios|undici|@vercel\/kv)["']/);
    }
  });
  it("no output claims live activation, hit rate or delivery", () => {
    const outs = [
      decodeRankedListValue(encodeRankedListValue(value)), valueMatchesKey(input, value),
      applyInvalidationCause(input, value, { type: "ingestion_wave", poolVersion: "w2" }), applyInvalidationCause(input, value, { type: "ttl_expiry", now: "2026-12-02T00:00:00Z" }),
      planInvalidation([{ type: "ingestion_wave", poolVersion: "w2" }, { type: "score_revision_bump", scoreRevision: "s2" }]),
    ];
    for (const o of outs) {
      expect(o.claim).toBe("contract_only");
      expect(JSON.stringify(o)).not.toMatch(/activat|hit.?rate|deliver|\blive\b|latency/i);
    }
  });
  it("the matrix names the owner gates without closing row 73", () => {
    expect(ROW73_MATRIX.closeout).toBe("Partial");
    const needs = ROW73_MATRIX.activationNeeds.join(" | ");
    for (const gate of ["storage choice", "credential", "activation", "observability"]) expect(needs).toContain(gate);
    expect(ROW73_MATRIX.unprovenLive).toContain("live hit-rate");
  });
});

describe("the stored value carries the provenance a replay needs", () => {
  it("rejects a value with no provenance, a short one, or one whose ids are in another order", () => {
    expect(() => encodeRankedListValue({ ...value, provenance: undefined as never })).toThrow(/provenance/);
    expect(() => encodeRankedListValue({ ...value, provenance: value.provenance.slice(0, 2) })).toThrow(/provenance/);
    expect(() => encodeRankedListValue({ ...value, provenance: [...value.provenance].reverse() })).toThrow(/provenance/);
  });

  it("rejects a tier that is not a whole non-negative number, and a relaxation that is not a string", () => {
    const bad = (patch: Record<string, unknown>) => ({ ...value, provenance: [{ ...value.provenance[0], ...patch }, value.provenance[1], value.provenance[2]] });
    expect(() => encodeRankedListValue(bad({ tier: -1 }) as never)).toThrow(/provenance/);
    expect(() => encodeRankedListValue(bad({ tier: 1.5 }) as never)).toThrow(/provenance/);
    expect(() => encodeRankedListValue(bad({ relaxations: [1] }) as never)).toThrow(/provenance/);
  });

  it("round-trips the provenance unchanged, so a replay sees the same tiers and pills", () => {
    const decoded = decodeRankedListValue(encodeRankedListValue(value));
    expect(decoded.state).toBe("present");
    expect(decoded.value!.provenance).toEqual(value.provenance);
  });

  it("refuses a value whose ladder config version differs from the key's, even when every other part matches", () => {
    expect(valueMatchesKey(input, value).state).toBe("present");
    const stale = { ...value, revisions: { ...value.revisions, ladderConfigVersion: "cfg2" } };
    const result = valueMatchesKey(input, stale);
    expect(result.state).toBe("conflicting");
    expect(result.diff).toContain("ladderConfigVersion");
  });
});
