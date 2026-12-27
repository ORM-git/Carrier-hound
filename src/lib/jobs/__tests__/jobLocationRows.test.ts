import { describe, expect, it } from "vitest";
import { jobLocationRows as f } from "../jobLocationRows";

const NOW = "2026-12-06T00:00:00.000Z";
describe("jobLocationRows", () => {
  it("one primary, source-stated list order, deduped case-insensitively", () => {
    const r = f({ source: "ashby", location: "A; B", locations: ["London, UK", "Berlin, DE", "london, uk", "  Paris  "], remote_scope: "hybrid", country_code: "GB" }, "j1", NOW);
    expect(r.map((x) => x.location)).toEqual(["London, UK", "Berlin, DE", "Paris"]);
    expect(r.filter((x) => x.is_primary)).toHaveLength(1);
    expect(r[0].is_primary).toBe(true);
    expect(r.every((x) => x.work_model === "hybrid" && x.source === "ashby" && x.job_id === "j1")).toBe(true);
  });
  it("country code only on the primary and only when two letters", () => {
    expect(f({ locations: ["X", "Y"], country_code: "US" }, "j", NOW).map((x) => x.country_code)).toEqual(["US", null]);
    expect(f({ locations: ["X"], country_code: "usa" }, "j", NOW)[0].country_code).toBeNull();
  });
  it("falls back to jobs.location, never splits free text", () => {
    const r = f({ location: "San Francisco, CA; New York, NY" }, "j", NOW);
    expect(r).toHaveLength(1);
    expect(r[0].location).toBe("San Francisco, CA; New York, NY");
  });
  it("unknown scope is unknown, never remote", () => {
    expect(f({ location: "X", remote_scope: "any" }, "j", NOW)[0].work_model).toBe("unknown");
    expect(f({ location: "X" }, "j", NOW)[0].work_model).toBe("unknown");
    expect(f({ location: "X", remote_scope: "remote" }, "j", NOW)[0].work_model).toBe("remote");
  });
  it("skips empty and Unspecified, caps the count and length", () => {
    expect(f({ location: "Unspecified" }, "j", NOW)).toEqual([]);
    expect(f({ location: "" }, "j", NOW)).toEqual([]);
    expect(f({ locations: Array.from({ length: 60 }, (_, i) => `L${i}`) }, "j", NOW)).toHaveLength(25);
    expect(f({ location: "x".repeat(500) }, "j", NOW)[0].location).toHaveLength(200);
  });
});
