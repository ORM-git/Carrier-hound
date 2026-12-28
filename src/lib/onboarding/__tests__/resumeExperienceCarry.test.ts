/**
 * SPEC 25 (29 Dec 2026): the onboarding profile carries the parse's roles, so the sync's full-fact-set branch has
 * something to copy.
 *
 * The defect was not in the sync: `onboarding.ts` copies `parsed.experience` into `experience_json` on the
 * nothing-curated branch, and `OnboardingResumeProfile` had no such field, so the copy was always skipped and a reader
 * who uploaded a resume naming their roles landed on /profile with "Work Experience 0".
 */
import { describe, expect, it } from "vitest";
import {
  EMPTY_RESUME_PROFILE,
  PROFILE_LIMITS,
  mergeAiProfile,
  parseResumeProfileRules,
  profileFromCandidateRow,
  type OnboardingResumeProfile,
} from "../resumeProfile";
import { syncParsedResumeFactsAtCommit } from "@/lib/auth/onboarding";

const RESUME = [
  "Priya Nair",
  "priya@example.invalid",
  "Summary",
  "Backend engineer with eight years building payments systems.",
  "Experience",
  "Senior Backend Engineer | Razorpay | Jan 2021 - Present",
  "Led the payments platform team.",
  "Backend Engineer | Freshworks | Jun 2017 - Dec 2020",
  "Built the billing service.",
  "Skills",
  "TypeScript, PostgreSQL, Go",
  "Education",
  "B.Tech Computer Science | NIT Trichy | 2017",
].join("\n");

/** A Supabase-shaped fake that answers the two reads the sync makes and records the write. */
function syncFake(opts: { candidate: Record<string, unknown> | null; profile: Record<string, unknown> }) {
  const writes: Array<Record<string, unknown>> = [];
  const supabase = {
    from(table: string) {
      const api: any = {
        select: () => api,
        eq: () => api,
        maybeSingle: async () =>
          table === "onboarding_resume_profiles"
            ? { data: { parse_status: "parsed", profile: opts.profile, parsed_at: "2026-12-29T00:00:00.000Z" }, error: null }
            : { data: opts.candidate, error: null },
        upsert: async (row: Record<string, unknown>) => {
          writes.push(row);
          return { error: null };
        },
      };
      return api;
    },
  };
  return { supabase, writes };
}

describe("SPEC 25: the parse's roles survive into the stored profile", () => {
  it("(a) a resume with an experience section yields roles, and the sync writes them to experience_json", async () => {
    const profile = parseResumeProfileRules(RESUME);
    expect(profile.experience?.length).toBeGreaterThan(0);
    expect(profile.experience?.[0].role).toMatch(/backend engineer/i);
    expect(profile.experience?.[0].company).toMatch(/razorpay/i);
    // The dates the years calculation and the /profile rows both read.
    expect(profile.experience?.[0].startDate).toMatch(/2021/i);

    // And the branch that copies it, in both shapes of "nothing curated": no row at all, and the contact-only row the
    // upload door itself writes (which is the shape that defeated three earlier fixes, so it is pinned here too).
    for (const candidate of [
      null,
      { confirmed_at: null, updated_at: "2026-12-29T00:00:00.000Z", skills: [], experience_json: [], education_json: [] },
    ]) {
      const { supabase, writes } = syncFake({ candidate, profile: profile as unknown as Record<string, unknown> });
      await expect(syncParsedResumeFactsAtCommit(supabase, "u-1")).resolves.toBe("updated");
      expect(writes).toHaveLength(1);
      const written = writes[0].experience_json as unknown[];
      expect(Array.isArray(written)).toBe(true);
      expect(written.length).toBeGreaterThan(0);
      expect((written[0] as Record<string, unknown>).role).toMatch(/backend engineer/i);
    }
  });

  it("(b) a parse with no roles OMITS the key - no empty array", () => {
    const profile = parseResumeProfileRules("Priya Nair\npriya@example.invalid\nSkills\nTypeScript, Go");
    expect("experience" in profile).toBe(false);
    expect(profile.experience).toBeUndefined();
    // The same rule for a parse that read nothing at all.
    expect("experience" in EMPTY_RESUME_PROFILE).toBe(false);
  });

  it("(c) a reader with curated facts is untouched - the sync takes the newer-confirmed branch", async () => {
    const profile = parseResumeProfileRules(RESUME) as unknown as Record<string, unknown>;
    const { supabase, writes } = syncFake({
      // Confirmed AFTER the parse, which is the case the guard protects: the reader curated facts and the parse is not
      // newer, so nothing is overwritten.
      candidate: { confirmed_at: "2026-12-30T00:00:00.000Z", updated_at: "2026-12-30T00:00:00.000Z", skills: ["Go"] },
      profile,
    });
    await expect(syncParsedResumeFactsAtCommit(supabase, "u-1")).resolves.toBe("skipped-newer-confirmed");
    expect(writes).toHaveLength(0);
  });

  it("(d) an unreadable parse carries no roles and clears nothing", () => {
    const profile = parseResumeProfileRules("");
    expect(profile).toEqual({ ...EMPTY_RESUME_PROFILE });
    expect("experience" in profile).toBe(false);
  });

  it("(e) the ranking read tolerates the extra key: same signals with it as without", () => {
    const withRoles = profileFromCandidateRow({
      skills: ["TypeScript", "Go"],
      headline: "Senior Backend Engineer",
      experience_json: [
        { role: "Senior Backend Engineer", company: "Razorpay", startDate: "2021-01", endDate: "present" },
        { role: "Backend Engineer", company: "Freshworks", startDate: "2017-06", endDate: "2020-12" },
      ],
    });
    const withoutRoles = profileFromCandidateRow({ skills: ["TypeScript", "Go"], headline: "Senior Backend Engineer" });

    expect(withRoles.skills).toEqual(withoutRoles.skills);
    // The roles are what the scorer reads out of the column, so they arrive as titles and add years.
    expect(withRoles.jobTitles.length).toBeGreaterThan(withoutRoles.jobTitles.length);
    expect(withRoles.yearsOfExperience).toBeGreaterThan(0);
    expect(withoutRoles.yearsOfExperience ?? 0).toBe(0);
    // And the extra key is carried through storage without changing the six fields the profile has always had.
    expect(withRoles.experience?.length).toBe(2);
    expect("experience" in withoutRoles).toBe(false);
  });

  it("(g) the byte cap holds with ten full roles: whole bullets go, never half a string", () => {
    // The cap used to trim skills only, which was enough while the profile had no experience. Ten roles of eight
    // bullets is up to 16,000 characters of bullets before any escaping, and JSON doubles a quote-heavy string - so the
    // trim had to learn a second thing to cut, in whole units: a bullet that stops mid-word is worse than no bullet.
    const quoteHeavy = '"'.repeat(PROFILE_LIMITS.eduChars);
    const roles = Array.from({ length: PROFILE_LIMITS.experience }, () => ({
      role: "R".repeat(PROFILE_LIMITS.titleChars),
      company: "C".repeat(PROFILE_LIMITS.titleChars),
      startDate: "2020-01",
      endDate: "2021-01",
      location: "L".repeat(PROFILE_LIMITS.locationChars),
      bullets: Array.from({ length: PROFILE_LIMITS.bulletsPerRole }, () => quoteHeavy),
    }));

    const profile = mergeAiProfile({ experience: roles } as any, EMPTY_RESUME_PROFILE);
    expect(JSON.stringify(profile).length).toBeLessThanOrEqual(PROFILE_LIMITS.maxJsonBytes);
    // The roles survive and the bullets are what gave way...
    expect(profile.experience?.length).toBe(PROFILE_LIMITS.experience);
    const keptBullets = profile.experience!.flatMap((e) => e.bullets);
    expect(keptBullets.length).toBeLessThan(PROFILE_LIMITS.experience * PROFILE_LIMITS.bulletsPerRole);
    // ...and every bullet that is still there is whole, not truncated.
    for (const bullet of keptBullets) expect(bullet.length).toBe(quoteHeavy.length);
  });

  it("(f) the AI merge takes the model's roles when it returns them, the rules' when it does not", () => {
    const rules = parseResumeProfileRules(RESUME);
    const aiEntries = [{ role: "Staff Engineer", company: "Acme", startDate: "Mar 2019", endDate: "Present", bullets: [] }];
    const merged = mergeAiProfile({ experience: aiEntries } as any, rules);
    expect(merged.experience?.map((e) => e.role)).toEqual(["Staff Engineer"]);

    const withoutAiRoles: OnboardingResumeProfile = mergeAiProfile({ skills: ["Rust"] } as any, rules);
    expect(withoutAiRoles.experience?.length).toBe(rules.experience?.length);
  });
});
