import { describe, it, expect } from "vitest";
import { computeFitDiagnostics, extractSkillsFromJob, toFitInput } from "@/lib/matcher/scoring";
import { leanProListFields } from "@/lib/jobs/leanList";

// Parity gate for the pool change (16 Dec): the feed's pool carries description text on a thousand rows only so the
// score can extract the skills a posting evidences. If those skills are derived once per job and stored, the pool can
// carry the list instead of the text - but only if the score is byte-identical through both inputs. These are the
// cases where that could break, named before the change rather than discovered after it.

const candidate: any = {
  name: "T", email: "", phone: "", location: "Remote", headline: "Backend Engineer", summary: "Engineer",
  skills: ["Python", "React", "SQL", "Kubernetes", "Excel"],
  experience: [{ id: "1", company: "X", role: "Backend Engineer", startDate: "2019", endDate: "Present", bullets: ["a"], needsReview: false }],
  education: [], certifications: [], rawText: "x", confirmedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

const base = { id: "j1", company: "Acme", location: "Remote", remote: true, category: "engineering" };

/** Score a job the way the feed does today, and the way it would with the derived list instead of the text. */
function bothWays(job: any) {
  const full = computeFitDiagnostics(candidate, toFitInput(job));
  const leanRow = { ...job, ...leanProListFields(job) };
  const lean = computeFitDiagnostics(candidate, toFitInput(leanRow));
  return { full, lean, leanRow };
}

describe("a stored evidenced-skill list scores identically to the description it came from", () => {
  it("no skills array, long description", () => {
    // Typed as any on purpose: the case is a row with NO skills key, so reading .skills is what it asserts and a
    // fixture type that declares the key would defeat it.
    const job: any = {
      ...base,
      title: "Senior Backend Engineer",
      description:
        "We are looking for an engineer to build services in Python and Go, own our Postgres schemas, and work with React on the client. " +
        "You will run workloads on Kubernetes and care about observability, testing and clear interfaces across the platform.",
    };
    expect(Array.isArray(job.skills)).toBe(false);
    const { full, lean } = bothWays(job);
    expect(full.matchedSkills.length).toBeGreaterThan(0);
    expect(lean.score).toBe(full.score);
    expect(lean.matchedSkills).toEqual(full.matchedSkills);
    expect(lean.missingSkills).toEqual(full.missingSkills);
  });

  it("empty description", () => {
    const job = { ...base, title: "Data Analyst", description: "", skills: ["SQL", "Excel"] };
    const { full, lean } = bothWays(job);
    expect(lean.score).toBe(full.score);
    expect(lean.matchedSkills).toEqual(full.matchedSkills);
  });

  it("skills named in prose only, no skills array", () => {
    const job = {
      ...base,
      title: "Platform Engineer",
      description:
        "Day to day you will write Terraform, look after Kubernetes clusters, tune Postgres, and pair with product engineers on React screens. " +
        "We value people who leave systems clearer than they found them.",
    };
    const { full, lean, leanRow } = bothWays(job);
    expect((leanRow as any).evidencedSkills.length).toBeGreaterThan(0);
    expect(lean.score).toBe(full.score);
    expect(lean.matchedSkills).toEqual(full.matchedSkills);
  });

  it("a stored array that disagrees with what the extractor derives today", () => {
    // The real risk: a row whose stored skills came from an older extractor and no longer describe the posting. The
    // derived list has to carry what the score reads TODAY, or the flag would quietly change what the card claims.
    const job = {
      ...base,
      title: "Backend Engineer",
      skills: ["COBOL"],
      description:
        "You will build services in Python and Go, model data in Postgres, and ship interfaces in React alongside a small platform team.",
    };
    const derived = extractSkillsFromJob(job as any);
    expect(derived).toContain("Python");
    expect(derived).toContain("COBOL");
    const { full, lean, leanRow } = bothWays(job);
    expect((leanRow as any).evidencedSkills).toEqual(derived);
    expect(lean.score).toBe(full.score);
    expect(lean.matchedSkills).toEqual(full.matchedSkills);
  });
});
