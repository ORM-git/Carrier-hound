import { describe, expect, it } from "vitest";
import { writeJobLocations } from "../../../../scripts/utils/jobLocationsWrite";

function mock() {
  const upserts: any[][] = [];
  const sb: any = {
    from: () => ({
      upsert: async (rows: any[]) => { upserts.push(rows); return { error: null }; },
      select: () => ({ in: () => ({ eq: async () => ({ data: [], error: null }) }) }),
    }),
  };
  return { sb, upserts };
}

describe("writeJobLocations", () => {
  it("dedupes job_id+location inside one upsert and keeps one primary per job", async () => {
    const { sb, upserts } = mock();
    const r = await writeJobLocations(sb, [
      { jobId: "j1", job: { locations: ["London", "Paris"] } },
      { jobId: "j1", job: { locations: ["Paris", "London"] } },
      { jobId: "j2", job: { location: "Berlin" } },
    ]);
    expect(r.error).toBeUndefined();
    const rows = upserts.flat();
    const keys = rows.map((x) => `${x.job_id}|${x.location}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(rows).toHaveLength(3);
    expect(rows.filter((x) => x.job_id === "j1" && x.is_primary)).toHaveLength(1);
  });
  it("returns an error instead of throwing", async () => {
    // The demote reads first since 26 Dec 2026, so the fake answers the read with nothing to demote.
    const sb: any = { from: () => ({ upsert: async () => ({ error: { message: "boom" } }), select: () => ({ in: () => ({ eq: async () => ({ data: [], error: null }) }) }) }) };
    const r = await writeJobLocations(sb, [{ jobId: "j", job: { location: "X" } }]);
    expect(r.error).toBe("boom");
  });
});
