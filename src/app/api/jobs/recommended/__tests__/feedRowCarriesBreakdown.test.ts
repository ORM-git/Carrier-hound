// A lean list row has no description and no skills, so a breakdown computed from the row as served can only say
// "Posting doesn't list this" - while the posting's own body names the skills. The feed computed the number from the
// full row and then sent no parts with it; only /api/jobs/search and /api/jobs/pro sent them.
//
// Live evidence, Pro account, build de09ba22df8a: ReactNative Developer (Supersourcing) printed 73% GOOD MATCH over
// Skills -, Experience -, Seniority -, Industry 100%, with "Primary Skills: Javascript,React Native, Redux, Design
// Patterns" in the body underneath.
//
// Two halves. The mechanism: sharedDisplayBreakdown on a row with no description states nothing, and the same posting
// with its evidence set states its skills - so which row the breakdown is computed FROM is the whole question. The
// wiring: the feed route must compute it from the full row and send it, which is asserted from the route's source
// because a route-level request needs the whole Supabase entitlement harness to say one thing about one field.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sharedDisplayBreakdown } from "@/lib/jobs/displayScore";
import { extractSkillsFromJob } from "@/lib/matcher/scoring";

const DESCRIPTION = "About the role: We are hiring a React Native developer.\nPrimary Skills: Javascript,React Native, Redux, Design Patterns\nSecondary Skills: Unit Testing, HTML/CSS, CI/CD\nRoles and Responsibilities: Build mobile apps, ship features, review code.\nExperience: 3-6 years. Location: Bengaluru.";
const answers = { roles: ["Frontend Developer"], experienceLevel: "mid",
  resumeProfile: { skills: ["React", "JavaScript"], years: 5, jobTitles: ["Frontend Developer"], preferredRoles: ["Frontend Developer"] } } as any;
// sharedDisplayBreakdown takes `now` as epoch milliseconds, not a Date. A Date compiled under the test runner
// (esbuild strips types) and failed `tsc` with TS2345 on both call sites.
const scoredAt = Date.parse("2026-12-01T09:00:00.000Z");
const row = (o: Record<string, unknown>) => ({
  id: "e1-rn", title: "ReactNative Developer", company: "Co", category: "engineering", country_code: "IN", country: "IN",
  salary_min: 100000, salary_max: 120000, currency: "USD", salary_period: "year", posted_at: "2026-11-29T00:00:00.000Z",
  created_at: "2026-11-29T00:00:00.000Z", skills: [], description: "", ...o,
});

describe("which row the breakdown is computed from decides the panel", () => {
  it("a row with no description and no evidence set states no skills, and blames the posting", () => {
    const b = sharedDisplayBreakdown(row({ description: "", skills: [] }) as any, answers, true, scoredAt);
    expect(b?.skills ?? null).toBeNull();
    expect(b?.unstated?.skills).toBe("job");
  });

  it("the same posting with its evidence set states its skills", () => {
    const evidenced = extractSkillsFromJob({ title: "ReactNative Developer", description: DESCRIPTION, skills: [], category: "engineering" } as any);
    expect(evidenced.length).toBeGreaterThan(0);
    const b = sharedDisplayBreakdown(row({ description: "", skills: [], lean: true, evidencedSkills: evidenced }) as any, answers, true, scoredAt);
    expect(b?.unstated?.skills ?? null).not.toBe("job");
  });
});

describe("the feed sends the parts its number was made of", () => {
  const src = readFileSync(join(__dirname, "..", "route.ts"), "utf8");

  it("imports sharedDisplayBreakdown", () => {
    expect(src).toMatch(/sharedDisplayBreakdown/);
    expect(src).toMatch(/from "@\/lib\/jobs\/displayScore"/);
  });

  it("attaches matchBreakdown in the same row object that carries matchScore, computed from the full row", () => {
    const at = src.indexOf("matchScore: servedRowScore,");
    expect(at, "the served-row matchScore line moved; this cell needs to be re-pointed at it").toBeGreaterThan(-1);
    const window = src.slice(at, at + 2000);
    expect(window).toMatch(/matchBreakdown: \(isPro \|\| isSignedIn\) \? sharedDisplayBreakdown\(row, displayAnswersFor\(row\), isPro, scoredAt\) : null/);
  });
});
