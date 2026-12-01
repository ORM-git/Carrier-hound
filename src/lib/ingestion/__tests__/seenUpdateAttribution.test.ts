import fs from "node:fs";
import { describe, expect, it } from "vitest";

describe("row 35: ingest.ts attributes successful in-place updates", () => {
  const src = fs.readFileSync("scripts/ingest.ts", "utf8");
  it("passes the onUpdated callback at the update call site", () => {
    expect(src).toMatch(/updateExistingJobs\(supabase, toUpdate, stats, hasJobDescriptionsTable, undefined, undefined,[\s\S]{0,200}seenResolved\.push/);
  });
  it("callback is invoked only inside the success branch", () => {
    expect(src).toMatch(/if \(!updErr\) \{\n          stats\.updated\+\+;\n          if \(onUpdated\) onUpdated\(\{ id, item \}\);/);
  });
  it("attributes the existing row's source (u.item.source), not the fetch source", () => {
    expect(src).toMatch(/seenResolved\.push\(\{ id: u\.id, source: u\.item\.source \?\? '', source_job_id: u\.item\.source_job_id \}\)/);
    expect(src).not.toMatch(/\(u\) => seenResolved\.push\(\{ id: u\.id, source: source\.type/);
  });
});
