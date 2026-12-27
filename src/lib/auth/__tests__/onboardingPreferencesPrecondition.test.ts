/**
 * The preferences precondition on "onboarding completed".
 *
 * Incident this pins (measured 16-25 Dec 2026): after the payment-first funnel shipped on 16 Dec, a new account no
 * longer walks through /onboarding on its way to the feed. It signs up, lands on /pricing, goes to /jobs, and from
 * the feed's own resume prompt to /resume - which writes candidate_profiles.confirmed_at. That one row was enough to
 * read as "completed", so the feed opened to a reader who had never answered a preference question, and served the
 * newest 500 jobs corpus-wide with every card on the 35 floor. 12 of the 17 accounts created since 16 Dec were in
 * exactly that state: a profile, a resume, and no user_preferences row.
 *
 * The first cell is the one that reds if the precondition is removed: a resume with no preferences is not a finished
 * account.
 */
import { describe, expect, it } from "vitest";
import { checkAccountOnboardingCompleted, evaluateAccountOnboarding, markAccountOnboardingCompleted } from "@/lib/auth/onboarding";
import { createFakeSupabase } from "./fakeSupabase";

describe("a resume without a preferences row is not a finished account", () => {
  it("candidate profile confirmed, no user_preferences row -> incomplete", async () => {
    const db = createFakeSupabase();
    db.insert("candidate_profiles", {
      user_id: "u-resume-only",
      confirmed_at: "2026-12-17T10:44:00Z",
      skills: ["sql", "python"],
      experience_json: [{ title: "Data Analyst" }],
      deleted_at: null,
    });
    expect(await checkAccountOnboardingCompleted(db.client, "u-resume-only")).toBe(false);
    expect(await evaluateAccountOnboarding(db.client, "u-resume-only")).toBe("incomplete");
  });

  it("onboarding Step 2 resume read, no user_preferences row -> incomplete", async () => {
    const db = createFakeSupabase();
    db.insert("onboarding_resume_uploads", { user_id: "u-step2-only", storage_path: "u-step2-only/onboarding/1.pdf" });
    db.insert("onboarding_resume_profiles", {
      user_id: "u-step2-only",
      parse_status: "parsed",
      source_storage_path: "u-step2-only/onboarding/1.pdf",
    });
    expect(await checkAccountOnboardingCompleted(db.client, "u-step2-only")).toBe(false);
  });

  // The other half of the same defect: the completion marker writes a user_preferences row carrying only
  // user_id / onboarding_completed / updated_at. A row that exists but has no roles cannot feed the feed either.
  it("a preferences row with no roles (marker-only) does not finish the account", async () => {
    const db = createFakeSupabase();
    db.insert("user_preferences", { user_id: "u-marker-only", onboarding_completed: true, deleted_at: null });
    db.insert("candidate_profiles", { user_id: "u-marker-only", confirmed_at: "2026-12-20T09:00:00Z", deleted_at: null });
    expect(await checkAccountOnboardingCompleted(db.client, "u-marker-only")).toBe(false);
  });
});

describe("the same account with the preferences it needs", () => {
  it("resume plus a preferences row carrying roles -> completed", async () => {
    const db = createFakeSupabase();
    db.insert("candidate_profiles", {
      user_id: "u-full",
      confirmed_at: "2026-12-17T10:44:00Z",
      skills: ["sql"],
      deleted_at: null,
    });
    db.insert("user_preferences", {
      user_id: "u-full",
      onboarding_completed: true,
      roles: ["Data Analyst"],
      deleted_at: null,
    });
    expect(await checkAccountOnboardingCompleted(db.client, "u-full")).toBe(true);
  });

  it("preferences with roles and a legacy name, no resume -> completed (the resume gate asks separately)", async () => {
    const db = createFakeSupabase();
    db.insert("profiles", { user_id: "u-legacy", full_name: "Legacy User", target_roles: [] });
    db.insert("user_preferences", { user_id: "u-legacy", onboarding_completed: true, roles: ["PM"], deleted_at: null });
    expect(await checkAccountOnboardingCompleted(db.client, "u-legacy")).toBe(true);
  });
});

describe("fail-open is unchanged", () => {
  it("a preferences read that fails answers unknown, never incomplete", async () => {
    const db = createFakeSupabase({
      failTables: { user_preferences: { code: "57P01", message: "terminating connection due to administrator command" } },
    });
    db.insert("candidate_profiles", { user_id: "u-blip", confirmed_at: "2026-12-17T10:44:00Z", deleted_at: null });
    expect(await evaluateAccountOnboarding(db.client, "u-blip")).toBe("unknown");
  });
});

describe("the completion marker needs a role", () => {
  const marked = (db: ReturnType<typeof createFakeSupabase>) =>
    db.calls.filter((c) => c === "upsert:profiles" || c === "upsert:user_preferences");

  it("no role on the live row and none in this write -> no marker in either table", async () => {
    const db = createFakeSupabase();
    db.insert("user_preferences", { user_id: "u-no-roles", roles: [], onboarding_completed: false, deleted_at: null });
    await markAccountOnboardingCompleted(db.client, "u-no-roles");
    await markAccountOnboardingCompleted(db.client, "u-no-row");
    expect(marked(db)).toEqual([]);
  });

  // The signup path writes roles and the marker together. A guard that reads only the live row would refuse it.
  it("roles in this write -> both markers, with no role on the live row", async () => {
    const db = createFakeSupabase();
    await markAccountOnboardingCompleted(db.client, "u-signup", undefined, ["Data Analyst"]);
    expect(marked(db)).toEqual(["upsert:profiles", "upsert:user_preferences"]);
  });

  it("a role on the live row -> both markers (Finish, after the early save)", async () => {
    const db = createFakeSupabase();
    db.insert("user_preferences", { user_id: "u-finish", roles: ["PM"], onboarding_completed: false, deleted_at: null });
    await markAccountOnboardingCompleted(db.client, "u-finish");
    expect(marked(db)).toEqual(["upsert:profiles", "upsert:user_preferences"]);
  });

  it("a roles read that fails does not refuse the marker", async () => {
    const db = createFakeSupabase({ missingDeletedAt: ["user_preferences"] });
    await markAccountOnboardingCompleted(db.client, "u-old-schema");
    expect(marked(db)).toEqual(["upsert:profiles", "upsert:user_preferences"]);
  });
});
