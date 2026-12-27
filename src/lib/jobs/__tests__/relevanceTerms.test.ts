// The terms this builds become the or=(title.ilike.%t%...) filter on the /jobs match feed: every term is
// another leading-wildcard ILIKE over the whole corpus. Two of the ten terms a real resume produced were
// "Summary" (a parsed section heading) and "B.Tech" (education), which matched nothing and made the query
// slower. These tests pin the term hygiene, not the query shape.
import { describe, expect, it } from "vitest";
import { CANDIDATE_MATCH_TERM_CAP, extractCandidateRelevanceTerms } from "@/lib/jobs/service";

const candidate = (over: Record<string, any> = {}) =>
  ({
    name: "Fixture",
    email: "fixture@example.invalid",
    phone: "",
    headline: "",
    summary: "",
    skills: [],
    experience: [],
    education: [],
    certifications: [],
    updatedAt: "2026-12-01T00:00:00Z",
    ...over,
  }) as any;

const lower = (terms: string[]) => terms.map((t) => t.toLowerCase());

describe("extractCandidateRelevanceTerms", () => {
  it("never turns a parsed section heading or a degree into a title term", () => {
    const terms = extractCandidateRelevanceTerms(
      candidate({
        headline: "Summary",
        skills: ["React", "B.Tech"],
        experience: [{ role: "B.Tech Computer Science", company: "Fixturecorp" }],
      })
    );
    const all = lower(terms).join(" | ");
    expect(all).not.toContain("summary");
    expect(all).not.toContain("btech");
    expect(all).not.toContain("b.tech");
    // The real skill on the same resume still gets through.
    expect(lower(terms)).toContain("react");
  });

  it("keeps whole role phrases and skills ahead of role fragments, and caps the OR", () => {
    const terms = extractCandidateRelevanceTerms(
      candidate({ skills: ["TypeScript", "Next.js", "Redux", "GraphQL"] }),
      { roles: ["Senior Frontend Developer", "React Developer", "Node.js Developer"] } as any
    );
    expect(terms.length).toBe(CANDIDATE_MATCH_TERM_CAP);
    expect(terms[0]).toBe("Senior Frontend Developer");
    // Skills outrank the two-word fragments that follow them.
    expect(lower(terms)).toContain("typescript");
    expect(lower(terms)).toContain("next.js");
    expect(lower(terms)).toContain("redux");
    expect(new Set(lower(terms)).size).toBe(terms.length);
  });

  it("drops the role fragments that are made only of generic words", () => {
    const terms = extractCandidateRelevanceTerms(candidate({ experience: [{ role: "Full Stack Developer" }] }));
    expect(terms).toEqual(["Full Stack Developer"]);
    expect(lower(terms)).not.toContain("full stack");
    expect(lower(terms)).not.toContain("stack developer");
  });

  // QA2 measured these twelve resume shapes against the first version of this fix: a term that merely
  // contained a heading word was dropped, so whole job families lost their only title term. An empty
  // list sets isRecommendedWithoutResume, so those users silently lost the resume-driven feed instead
  // of seeing an error. Every one of these must keep its title term.
  const TITLES_WITH_HEADING_WORDS = [
    "Project Manager",
    "Personal Assistant",
    "Education Counsellor",
    "Contact Centre Agent",
    "Training Specialist",
    "Experience Designer",
  ];

  it.each(TITLES_WITH_HEADING_WORDS)("keeps the title term for %s even though it contains a heading word", (title) => {
    const terms = extractCandidateRelevanceTerms(candidate({ experience: [{ role: title }] }));
    expect(terms.length).toBeGreaterThan(0);
    expect(lower(terms)).toContain(title.toLowerCase());
  });

  it("keeps Project Manager alongside a skill list, and never comes out empty", () => {
    const withSkills = extractCandidateRelevanceTerms(
      candidate({ skills: ["PMP", "Agile", "Jira", "Stakeholder Management"] })
    );
    expect(withSkills.length).toBeGreaterThan(0);
    const terms = extractCandidateRelevanceTerms(
      candidate({
        skills: ["PMP", "Agile", "Jira", "Stakeholder Management"],
        experience: [{ role: "Project Manager" }],
      })
    );
    expect(terms[0]).toBe("Project Manager");
    expect(lower(terms)).toContain("agile");
  });

  it("keeps a schooling word that is part of a real title", () => {
    const terms = extractCandidateRelevanceTerms(candidate({ experience: [{ role: "Graduate Engineer Trainee" }] }));
    expect(terms).toContain("Graduate Engineer Trainee");
  });
});
