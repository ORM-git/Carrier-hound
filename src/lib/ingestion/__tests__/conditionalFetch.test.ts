import { describe, expect, it } from "vitest";
import {
  CONDITIONAL_FETCH_VERSION,
  conditionalHeaders,
  interpretStatus,
  nextIntervalMinutes,
  type CadencePolicy,
} from "../conditionalFetch";

const registry = { greenhouse: { etag: true, lastModified: true }, lever: { etag: true, lastModified: false } } as const;
const policy: CadencePolicy = { minMinutes: 30, maxMinutes: 720, backoffFactor: 2 };

describe("row 81 conditional fetch + adaptive cadence (offline contract, unwired)", () => {
  it("is versioned", () => {
    expect(CONDITIONAL_FETCH_VERSION).toBe("conditional-fetch-v1");
  });

  it("sends validators only for declared providers and only the stored values", () => {
    expect(conditionalHeaders(registry, "greenhouse", { etag: '"abc"', lastModified: "Wed, 01 Nov 2026 00:00:00 GMT" })).toEqual({
      "If-None-Match": '"abc"',
      "If-Modified-Since": "Wed, 01 Nov 2026 00:00:00 GMT",
    });
    expect(conditionalHeaders(registry, "lever", { etag: '"abc"', lastModified: "Wed" })).toEqual({ "If-None-Match": '"abc"' });
    expect(conditionalHeaders(registry, "unknown-provider", { etag: '"abc"', lastModified: "Wed" })).toEqual({});
    expect(conditionalHeaders(registry, "greenhouse", { etag: null, lastModified: null })).toEqual({});
  });

  it("a 304 counts only when validators were sent; a bare 304 is an error", () => {
    expect(interpretStatus(304, true)).toBe("not_modified");
    expect(interpretStatus(304, false)).toBe("error");
    expect(interpretStatus(200, false)).toBe("full");
    expect(interpretStatus(500, true)).toBe("error");
    expect(interpretStatus(429, true)).toBe("error");
  });

  it("cadence backs off on unchanged, floors on change, freezes on weak evidence", () => {
    expect(nextIntervalMinutes(60, "unchanged", policy)).toBe(120);
    expect(nextIntervalMinutes(480, "unchanged", policy)).toBe(720); // capped
    expect(nextIntervalMinutes(720, "unchanged", policy)).toBe(720);
    expect(nextIntervalMinutes(480, "changed", policy)).toBe(30); // floor
    expect(nextIntervalMinutes(60, "fetch_failed_or_incomplete", policy)).toBe(60); // frozen
    expect(nextIntervalMinutes(0, "unchanged", policy)).toBe(30); // garbage input -> floor
  });

  it("freezing clamps an out-of-band current interval to [min,max]", () => {
    expect(nextIntervalMinutes(5000, "fetch_failed_or_incomplete", policy)).toBe(720);
    expect(nextIntervalMinutes(5, "fetch_failed_or_incomplete", policy)).toBe(30);
  });

  it("every outcome stays within [min,max] across the whole band", () => {
    for (let cur = 1; cur <= 3000; cur += 11) {
      for (const outcome of ["changed", "unchanged", "fetch_failed_or_incomplete"] as const) {
        const n = nextIntervalMinutes(cur, outcome, policy);
        expect(n).toBeGreaterThanOrEqual(30);
        expect(n).toBeLessThanOrEqual(720);
      }
    }
  });

  it("rejects an invalid policy before computing anything", () => {
    expect(() => nextIntervalMinutes(60, "unchanged", { ...policy, minMinutes: 0 })).toThrow(RangeError);
    expect(() => nextIntervalMinutes(60, "unchanged", { ...policy, minMinutes: -30 })).toThrow(RangeError);
    expect(() => nextIntervalMinutes(60, "unchanged", { ...policy, minMinutes: Number.NaN })).toThrow(RangeError);
    expect(() => nextIntervalMinutes(60, "unchanged", { ...policy, maxMinutes: 10 })).toThrow(RangeError);
    expect(() => nextIntervalMinutes(60, "unchanged", { ...policy, backoffFactor: 0.5 })).toThrow(RangeError);
    expect(() => nextIntervalMinutes(60, "unchanged", { ...policy, backoffFactor: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });
});
