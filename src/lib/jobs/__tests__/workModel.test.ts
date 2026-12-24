import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { workModelLabel } from "../workModel";
import { jobFacts } from "../jobFacts";

// CM mobile item 20 follow-up: the work-model label follows remoteScope; hybrid is never shown as On-site.
describe("workModelLabel", () => {
  it.each([
    [{ remote: false, remoteScope: "hybrid" }, "Hybrid"],
    [{ remote: true, remoteScope: "hybrid" }, "Hybrid"],
    [{ remote: false, location: "London (Hybrid)" }, "Hybrid"],
    [{ remote: false, remoteScope: "onsite" }, "On-site"],
    [{ remote: true, remoteScope: "worldwide" }, "Remote"],
    [{ remote: false, remoteScope: "remote" }, "Remote"],
    [{ remote: true, remoteScope: "us-only" }, "Remote"],
    [{ remote: false, remoteScope: "any" }, "Flexible"],
    [{ remote: false }, null],
    [{ remote: false, location: "Pune, India" }, null],
    [{ remote: false, location: "Onsite - Paris" }, "On-site"],
    [{ remote: true }, "Remote"],
  ] as const)("%j -> %s", (job, label) => {
    expect(workModelLabel(job)).toBe(label);
  });

  it("the card and the detail both read the label from the shared source", () => {
    // Assert the shared source, not a deleted expression. The behaviour this test exists for is one label on both
    // surfaces, so both are required to call jobFacts() and render facts.workModel, and neither may re-derive the
    // label itself (that is how Hybrid printed as On-site on one surface and not the other).
    const surfaces = [
      ["card", readFileSync("src/components/jobs/JobCardContent.tsx", "utf8")],
      ["detail", readFileSync("src/components/jobs/JobDetailView.tsx", "utf8")],
    ] as const;
    for (const [name, text] of surfaces) {
      expect(text, name).toContain('import { jobFacts } from "@/lib/jobs/jobFacts"');
      expect(text, name).toContain("jobFacts(job)");
      expect(text, name).toContain("facts.workModel");
      expect(text, name).not.toContain("workModelLabel(");
      expect(text, name).not.toContain("workModelDetailLabel(");
      expect(text, name).not.toContain('{job.remote ? "Remote" : "On-site"}');
    }
  });

  it("the shared source is the one that decides Hybrid, so both surfaces print it", () => {
    expect(jobFacts({ title: "Designer", remote: false, remoteScope: "hybrid" }).workModel).toBe("Hybrid");
    expect(jobFacts({ title: "Designer", remote: true, remoteScope: "hybrid" }).workModel).toBe("Hybrid");
    expect(jobFacts({ title: "Designer", remote: false, remoteScope: "hybrid" }).workModel).not.toBe("On-site");
  });

  it("a job that states no work model shows none, instead of On-site", () => {
    const facts = jobFacts({ title: "Designer", location: "Pune, India", remote: false, remoteScope: null });
    expect(facts.workModel).toBeNull();
    expect(facts.locationRepeatsWorkModel).toBe(false);
  });
});
