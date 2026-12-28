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
  trimProfileForTest,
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
    const roles = Array.from({ length: PROFILE_LIMITS.experience }, (_, i) => ({
      // The first role's title and company carry the characters JSON escapes, so the escaping claim is exercised on the
      // fields it is claimed for and not only on the bullets.
      // Unique per entry: SPEC 26's merge dedupes by role + company, so ten identical roles would collapse to one and
      // the fixture would stop being ten roles at all.
      role: i === 0 ? '"\\'.repeat(PROFILE_LIMITS.titleChars / 2) : `${"R".repeat(PROFILE_LIMITS.titleChars - 2)}${String(i).padStart(2, "0")}`,
      company: i === 0 ? '"\\'.repeat(PROFILE_LIMITS.titleChars / 2) : `${"C".repeat(PROFILE_LIMITS.titleChars - 2)}${String(i).padStart(2, "0")}`,
      startDate: `20${String(10 + i).padStart(2, "0")}-01`,
      endDate: `20${String(11 + i).padStart(2, "0")}-01`,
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

  it("(i) with the cap lowered, whole roles go - the oldest first - and no string is cut", () => {
    // The production cap cannot reach this branch (the arithmetic is in trimToByteCap), so the cell lowers the cap
    // rather than raising the caps: the branch has a defined outcome if those caps ever move, and here it is exercised.
    const roles = Array.from({ length: 8 }, (_, i) => ({
      role: `Role ${i}`,
      company: `Company ${i}`,
      startDate: `20${String(10 + i).padStart(2, "0")}-01`,
      endDate: `20${String(11 + i).padStart(2, "0")}-01`,
      bullets: ["A bullet that will have to go because the cap is small."],
    }));
    const profile = mergeAiProfile({ experience: roles } as any, EMPTY_RESUME_PROFILE);
    expect(profile.experience?.length).toBe(8);

    trimProfileForTest(profile, 900);
    expect(JSON.stringify(profile).length).toBeLessThanOrEqual(900);
    // Roles were dropped from the oldest end, so what survives is the newest few, in order and whole. The fixture's
    // dates ascend with the index, so the stored order is the reverse of the source order.
    const newestFirst = [...roles].reverse().map((r) => r.role);
    const kept = profile.experience ?? [];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(8);
    expect(kept.map((e) => e.role)).toEqual(newestFirst.slice(0, kept.length));
    for (const e of kept) {
      expect(e.role).toMatch(/^Role \d+$/);
      expect(e.company).toMatch(/^Company \d+$/);
    }
  });

  it("(j) the production path trims at the default cap - nothing outside the module can lower it", () => {
    // The cap is a required argument of the private trim and finalize passes the constant, so this cell is the guard
    // that the production path really uses 32,768: seven roles of quote-heavy bullets sit just under it, and the
    // production path must keep every one of them. A production call site that passed a smaller cap would trim here.
    expect(PROFILE_LIMITS.maxJsonBytes).toBe(32768);
    const quoteHeavy = '"'.repeat(PROFILE_LIMITS.eduChars);
    const roles = Array.from({ length: 7 }, (_, i) => ({
      role: `Role ${i}`,
      company: `Company ${i}`,
      startDate: `20${String(10 + i).padStart(2, "0")}-01`,
      endDate: `20${String(11 + i).padStart(2, "0")}-01`,
      bullets: Array.from({ length: PROFILE_LIMITS.bulletsPerRole }, () => quoteHeavy),
    }));
    const profile = mergeAiProfile({ experience: roles } as any, EMPTY_RESUME_PROFILE);
    expect(JSON.stringify(profile).length).toBeLessThanOrEqual(PROFILE_LIMITS.maxJsonBytes);
    expect(profile.experience?.length).toBe(7);
    expect(profile.experience!.flatMap((e) => e.bullets).length).toBe(7 * PROFILE_LIMITS.bulletsPerRole);
  });

  it("(k) the order key is total: same month, title and employer still order deterministically", () => {
    // Without the end date and the place in the key, two such entries fall through to Array.sort's stability, which
    // preserves the input order - and the input order is what this sort exists to stop depending on.
    // Through the ROW READER, not the merge: since SPEC 26 the merge dedupes by role + company, so the very entries
    // that need the end date in the key would be collapsed to one before the sort saw them. The reader is the other
    // path into finalize, and it does not dedupe.
    const tied = [
      { role: "Engineer", company: "Acme", startDate: "Jan 2020", endDate: "Dec 2021", bullets: [] },
      { role: "Engineer", company: "Acme", startDate: "Jan 2020", endDate: "Mar 2024", bullets: [] },
    ];
    const first = profileFromCandidateRow({ experience_json: tied });
    const again = profileFromCandidateRow({ experience_json: [...tied].reverse() });
    // Later end date first, and the same order whichever way the entries arrive.
    expect(first.experience?.map((e) => e.endDate)).toEqual(["Mar 2024", "Dec 2021"]);
    expect(again.experience?.map((e) => e.endDate)).toEqual(first.experience?.map((e) => e.endDate));
  });

  it("(l) a role whose start cannot be read sorts LAST, even when its end date is recent", () => {
    // Falling back to the end date would let a broken-start role outrank a genuinely older one, and the trim drops from
    // the end - so the broken entry would be protected and the real older role dropped.
    const roles = [
      { role: "Undated", company: "Acme", startDate: "", endDate: "Mar 2024", bullets: [] },
      { role: "Older", company: "Acme", startDate: "Jan 2019", endDate: "Dec 2020", bullets: [] },
    ];
    const profile = mergeAiProfile({ experience: roles } as any, EMPTY_RESUME_PROFILE);
    expect(profile.experience?.map((e) => e.role)).toEqual(["Older", "Undated"]);
  });

  it("(h) the stored order is newest first, whatever order the source used, so the trim's 'oldest' is true", () => {
    // The trim drops from the END of the list. That is only the oldest role if something established the order, and
    // nothing upstream promises one: a resume that lists roles oldest-first would otherwise lose its newest role first.
    const outOfOrder = [
      { role: "Junior Engineer", company: "Freshworks", startDate: "Jun 2017", endDate: "Dec 2020", bullets: [] },
      { role: "Principal Engineer", company: "Razorpay", startDate: "Jan 2024", endDate: "Present", bullets: [] },
      { role: "Senior Engineer", company: "Razorpay", startDate: "Jan 2021", endDate: "Dec 2023", bullets: [] },
    ];
    const profile = mergeAiProfile({ experience: outOfOrder } as any, EMPTY_RESUME_PROFILE);
    expect(profile.experience?.map((e) => e.role)).toEqual(["Principal Engineer", "Senior Engineer", "Junior Engineer"]);

    // Deterministic tie-break: the same start date orders by role, so a re-parse of an unchanged resume cannot reshuffle
    // a stored profile.
    const tied = [
      { role: "Zeta Engineer", company: "Acme", startDate: "Jan 2020", endDate: "Present", bullets: [] },
      { role: "Alpha Engineer", company: "Acme", startDate: "Jan 2020", endDate: "Present", bullets: [] },
    ];
    const first = mergeAiProfile({ experience: tied } as any, EMPTY_RESUME_PROFILE);
    const again = mergeAiProfile({ experience: [...tied].reverse() } as any, EMPTY_RESUME_PROFILE);
    expect(first.experience?.map((e) => e.role)).toEqual(["Alpha Engineer", "Zeta Engineer"]);
    expect(again.experience?.map((e) => e.role)).toEqual(first.experience?.map((e) => e.role));
  });

  it("(f) the AI merge is a union: the model's roles are added to the rules' set, never swapped for it", () => {
    // Re-cut when SPEC 26's merge half landed. This cell used to assert the model's set REPLACED the rules' set, which
    // was the behaviour the merge half replaced: a model answer of one role used to drop every role the rules found.
    const rules = parseResumeProfileRules(RESUME);
    const aiEntries = [{ role: "Staff Engineer", company: "Acme", startDate: "Mar 2019", endDate: "Present", bullets: [] }];
    const merged = mergeAiProfile({ experience: aiEntries } as any, rules);
    expect(merged.experience?.map((e) => e.role)).toContain("Staff Engineer");
    for (const role of rules.experience?.map((e) => e.role) ?? []) expect(merged.experience?.map((e) => e.role)).toContain(role);
    expect(merged.experience?.length).toBe((rules.experience?.length ?? 0) + 1);

    // And a model answer with no roles leaves the rules' set exactly as it was.
    const withoutAiRoles: OnboardingResumeProfile = mergeAiProfile({ skills: ["Rust"] } as any, rules);
    expect(withoutAiRoles.experience?.length).toBe(rules.experience?.length);
  });
});
