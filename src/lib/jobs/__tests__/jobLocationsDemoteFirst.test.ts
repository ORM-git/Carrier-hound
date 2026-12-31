import { describe, expect, it } from "vitest";
import { writeJobLocations } from "../../../../scripts/utils/jobLocationsWrite";

// 26 Dec 2026: demote first, then upsert, so a job never carries two primary rows - the precondition for a partial
// unique index on job_locations (job_id) WHERE is_primary. This drives the writer against an in-memory table and checks
// the table's state after every single statement, which is what a concurrent reader would see between them.
function table(initial: Array<{ job_id: string; location: string; is_primary: boolean }>) {
  const rows = initial.map((r) => ({ ...r }));
  const states: Array<Array<{ job_id: string; location: string; is_primary: boolean }>> = [];
  const log: string[] = [];
  const snap = () => states.push(rows.map((r) => ({ ...r })));
  const sb: any = {
    from: () => ({
      upsert: async (part: any[]) => {
        log.push("upsert");
        for (const p of part) {
          const hit = rows.find((r) => r.job_id === p.job_id && r.location === p.location);
          if (hit) hit.is_primary = p.is_primary;
          else rows.push({ job_id: p.job_id, location: p.location, is_primary: p.is_primary });
        }
        snap();
        return { error: null };
      },
      select: () => ({
        in: (_c: string, ids: string[]) => ({
          eq: async () => {
            log.push("select");
            return { data: rows.filter((r) => ids.includes(r.job_id) && r.is_primary).map((r) => ({ job_id: r.job_id, location: r.location })), error: null };
          },
        }),
      }),
      update: (patch: any) => ({
        eq: (_a: string, jobId: string) => ({
          eq: async (_b: string, location: string) => {
            log.push("update");
            for (const r of rows) if (r.job_id === jobId && r.location === location) Object.assign(r, patch);
            snap();
            return { error: null };
          },
        }),
      }),
    }),
  };
  return { sb, rows, states, log };
}
const primaries = (rs: Array<{ job_id: string; is_primary: boolean }>, job: string) => rs.filter((r) => r.job_id === job && r.is_primary).length;

describe("job_locations: one primary per job, at every step", () => {
  it("a job whose primary moves never shows two primary rows between the statements", async () => {
    const t = table([{ job_id: "j1", location: "London", is_primary: true }]);
    const r = await writeJobLocations(t.sb, [{ jobId: "j1", job: { locations: ["Paris", "London"] } }]);
    expect(r.error).toBeUndefined();
    expect(r.demoted).toBe(1);
    expect(t.log[0]).toBe("select");
    expect(t.log.indexOf("update")).toBeLessThan(t.log.indexOf("upsert"));
    for (const state of t.states) expect(primaries(state, "j1")).toBeLessThanOrEqual(1);
    expect(primaries(t.rows, "j1")).toBe(1);
    expect(t.rows.find((x) => x.is_primary)!.location).toBe("Paris");
  });

  it("the demote reads the incoming primary from the rows being written: an unchanged primary is not demoted", async () => {
    const t = table([{ job_id: "j1", location: "Paris", is_primary: true }]);
    const r = await writeJobLocations(t.sb, [{ jobId: "j1", job: { locations: ["Paris", "Berlin"] } }]);
    expect(r.demoted).toBe(0);
    expect(t.log).not.toContain("update");
    for (const state of t.states) expect(primaries(state, "j1")).toBe(1);
  });

  it("a demote that fails writes nothing, so the job keeps its old primary", async () => {
    const t = table([{ job_id: "j1", location: "London", is_primary: true }]);
    const failing = { from: () => ({ ...t.sb.from(), update: () => ({ eq: () => ({ eq: async () => ({ error: { message: "nope" } }) }) }) }) };
    const r = await writeJobLocations(failing, [{ jobId: "j1", job: { locations: ["Paris"] } }]);
    expect(r.error).toBe("nope");
    expect(r.written).toBe(0);
    expect(t.log).not.toContain("upsert");
    expect(primaries(t.rows, "j1")).toBe(1);
  });
});
