import { describe, it, expect } from "vitest";
import { matchesPostgrestOr } from "./postgrestLogicTree";
import {
  buildExperienceLevelOrClause,
  classifyJobExperienceLevel,
  matchesExperienceLevelFilter,
  CANONICAL_EXPERIENCE_LEVELS,
} from "../experienceLevels";

/**
 * The Level facet keeps SUBSTRING matching and vetoes a keyword only in a literal phrase where it names a function
 * (26 Dec 2026). Each title is driven through both halves: the client classifier and the server clause the feed sends,
 * evaluated against the row. They must agree, and every title lands somewhere - a refused positive arm must never be
 * refused by the negative arms too.
 */
const serverLevels = (title: string) =>
  CANONICAL_EXPERIENCE_LEVELS.filter((level) => matchesPostgrestOr(buildExperienceLevelOrClause(level)!, { title, job_type: "job" }));
const clientLevels = (title: string) =>
  CANONICAL_EXPERIENCE_LEVELS.filter((level) => matchesExperienceLevelFilter({ title, job_type: "job" }, level));

const CASES: Array<[string, string]> = [
  // The six measured titles.
  ["Staffing Coordinator", "mid"],
  ["Pleading Clerk", "mid"],
  ["Lead Generation Executive", "mid"],
  ["Data Entry Operator", "mid"],
  ["Principal (School)", "mid"],
  ["Graduate Engineer Trainee", "entry"],
  // Substring is load-bearing: these stay lead.
  ["Team Leader", "lead"],
  ["Leadership Development Manager", "lead"],
  ["Teamlead Operations", "lead"],
  ["Crew Leads", "lead"],
  // principal is conditional on a school word, so the reordered forms move and the rank stays.
  ["School Principal", "mid"],
  ["Principal, Elementary", "mid"],
  ["Principal Scientist", "lead"],
  ["Principal Engineer, High Performance Computing", "lead"],
  // The rest of the list, and a stronger level word still wins over the new entry words.
  ["Re-entry Program Coordinator", "mid"],
  ["Reentry Case Manager", "mid"],
  ["Senior Graduate Analyst", "senior"],
  ["Lead Trainee Coordinator", "lead"],
  ["Staff Software Engineer", "lead"],
];

describe("Level facet: literal negative context, substring kept", () => {
  for (const [title, tier] of CASES) {
    it(`${title} -> ${tier}, the same on both sides`, () => {
      expect(classifyJobExperienceLevel(title, "job"), "client tier").toBe(tier);
      const server = serverLevels(title);
      expect(server, "server and client select the same levels").toEqual(clientLevels(title));
      expect(server, "the title lands in its tier").toContain(tier);
      expect(server.length, "and in at least one level").toBeGreaterThan(0);
    });
  }
});
