/**
 * Row 2, 20 Dec 2026: one job printed one number on the Tracker and another on its card, because the routes that score
 * it hand the scorer different text for the same row.
 *
 * /api/jobs/search resolves the posting body out of job_descriptions before it scores (its own comment: jobs.description
 * is empty for almost every row). /api/jobs/recommended, /api/jobs/pro and /api/jobs/top10 score jobs.description, which
 * is null on 95.8% of active rows. For a row that lists no skills of its own - 62% of the newest 600, measured in
 * resumeSkillsPart - that text is the only thing that can separate two jobs, so the two paths printed different numbers
 * for one job.
 *
 * The fix is the evidence set: a lean row carries it (evidencedSkills, derived at ingest by deriveScoringInputs ->
 * extractSkillsFromJob) and a row that carries its body derives it with the same function. These cells pin that a row
 * scores the same whichever of the two shapes it arrives in, and that a row which states its own skills is untouched.
 */
import { describe, expect, it } from "vitest";
import corpusJson from "@/lib/eval/__fixtures__/golden-score-corpus.json";
import { goldenAnswers, type GoldenCorpus } from "@/lib/eval/goldenScoreCorpus";
import { scoreJobRecommendation } from "@/lib/jobs/recommendations";
import { deriveScoringInputs } from "@/lib/jobs/scoringInputs";
import { boostBelow80, remapResumeScore } from "@/lib/matcher/scoring";

const corpus = corpusJson as unknown as GoldenCorpus;
const now = Date.parse(corpus.now);

/** The number a card prints for this row, the same remap sharedDisplayScore applies on the wire. */
const shown = (job: any, answers: any) =>
  remapResumeScore(boostBelow80(scoreJobRecommendation(job, answers, now).score));

/** A posting body of the length real rows carry in job_descriptions (2-8k chars). */
const BODY = (job: any) =>
  `${job.title} at ${job.company}. ` +
  Array.from({ length: 12 }, (_, i) =>
    `Requirement ${i + 1}: the stack is ${job.skills.join(", ")} and you will ship with it.`).join(" ");

describe("row 2: one job, one number, whichever route scores it", () => {
  const profile = corpus.profiles.find((p) => p.key === "fe-senior-remote")!;
  const answers = goldenAnswers(profile, now);
  const source = { ...corpus.jobs[0], skills: ["React", "TypeScript"] } as any;
  const body = BODY(source);

  it("a row with no skills list scores the same from its body as from the write-time evidence set", () => {
    // The Tracker's shape: /api/jobs/search resolves the body, the row lists no skills of its own.
    const tracker = { ...source, skills: [], description: body };
    // The feed's shape once scoring_inputs is backfilled: the lean row, no body, the evidence derived at ingest.
    const derived = deriveScoringInputs({ title: source.title, description: body, skills: [], category: source.category });
    const lean = { ...source, skills: [], description: "", lean: true, evidencedSkills: derived.skills };

    // Not the same number for the wrong reason: the evidence set has to be there for the cell to mean anything.
    expect(derived.skills.length).toBeGreaterThan(0);
    expect(shown(lean, answers)).toBe(shown(tracker, answers));
    expect(scoreJobRecommendation(lean, answers, now).breakdown.stated.skills).toBe(true);
  });

  it("a row that states its own skills list is untouched by the evidence set", () => {
    const listed = { ...source, description: "" };
    const withBody = { ...source, description: body };
    // The listed branch still wins: neither a body nor a stale evidence set may move a row that states its own skills.
    expect(shown(withBody, answers)).toBe(shown(listed, answers));
    expect(shown({ ...source, description: "", lean: true, evidencedSkills: ["Kubernetes"] }, answers)).toBe(shown(listed, answers));
  });

  it("a row with neither a body nor evidence says so, instead of scoring the silence", () => {
    const nothing = { ...source, skills: [], description: "" };
    const part = scoreJobRecommendation(nothing, answers, now).breakdown;
    expect(part.stated.skills).toBe(false);
  });
});

/**
 * Owner decision, 20 Dec 2026: a part is stated for every candidate on this job or for none of them. Before it, a
 * reader whose skills the posting named got a stated 4.375 of 35 while a reader whose skills it did not name got the
 * stripped credit (22.5 points), so matching scored below matching nothing: 57.10 against 73.43 on one posting. These
 * cells pin the order in both directions, on the two row shapes that carry most of the corpus.
 */
describe("row 2: a stated match never scores below silence", () => {
  const profile = corpus.profiles.find((p) => p.key === "fe-senior-remote")!;
  const answers = goldenAnswers(profile, now);
  const withSkills = (skills: string[]) => ({ ...answers, resumeProfile: { ...answers.resumeProfile, skills } }) as any;
  const react = withSkills(["React"]);
  const vue = withSkills(["Frameworks & Libraries: Vue"]);

  it("a row with no skills list: the candidate who matches scores above the one who matches nothing", () => {
    const row = { ...corpus.jobs[0], skills: [], description: BODY({ ...corpus.jobs[0], skills: ["React", "TypeScript"] }) } as any;
    const reactPart = scoreJobRecommendation(row, react, now).breakdown;
    const vuePart = scoreJobRecommendation(row, vue, now).breakdown;
    expect(reactPart.stated.skills).toBe(true);
    expect(vuePart.stated.skills).toBe(true);
    expect(reactPart.skillsScore).toBeGreaterThan(vuePart.skillsScore);
    expect(shown(row, react)).toBeGreaterThan(shown(row, vue));
  });

  it("a row that lists its own skills: same order, and it always held here", () => {
    // Three skills, not two: SKILLS_EVIDENCE_MIN is 3, so a two-skill posting with no body is no longer evidence of fit
    // and both candidates now tie on it (the cell below pins that). This cell is the order itself, and it needs a row
    // that states enough to be measured at all.
    const row = { ...corpus.jobs[0], skills: ["React", "TypeScript", "Next.js"], description: "" } as any;
    expect(shown(row, react)).toBeGreaterThan(shown(row, vue));
  });

  it("a row below the evidence minimum is measured against the minimum, so the candidates it does tell apart are told apart", () => {
    // 24 Dec: the evidence minimum is a floor on the DENOMINATOR, not a cutoff on the list. This cell used to pin the
    // opposite consequence - two skills made the part unstated, so the candidate who shares both read the same number
    // as the one who shares neither. A posting that names two skills has said two things, so the reader who has one
    // of them gets a third of the part and the reader who has neither gets zero, and the part still cannot be full: a
    // two-skill list can never earn 35.
    const row = { ...corpus.jobs[0], skills: ["React", "TypeScript"], description: "" } as any;
    const reactPart = scoreJobRecommendation(row, react, now).breakdown;
    const vuePart = scoreJobRecommendation(row, vue, now).breakdown;
    expect(reactPart.stated.skills).toBe(true);
    expect(vuePart.stated.skills).toBe(true);
    // One of the two (React, not TypeScript) over a denominator of three: 35 x 1/3.
    expect(Math.round(reactPart.skillsScore * 100) / 100).toBe(11.67);
    expect(vuePart.skillsScore).toBe(0);
    expect(shown(row, react)).toBeGreaterThan(shown(row, vue));
  });

  it("a job that evidences nothing gives every candidate the same credit", () => {
    const row = { ...corpus.jobs[0], skills: [], description: "" } as any;
    const reactPart = scoreJobRecommendation(row, react, now).breakdown;
    const vuePart = scoreJobRecommendation(row, vue, now).breakdown;
    expect(reactPart.stated.skills).toBe(false);
    expect(vuePart.stated.skills).toBe(false);
    expect(reactPart.skillsScore).toBe(vuePart.skillsScore);
    expect(shown(row, react)).toBe(shown(row, vue));
  });
});
