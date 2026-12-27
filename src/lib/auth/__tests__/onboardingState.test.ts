import { describe, expect, it } from "vitest";
import { checkAccountOnboardingCompleted, evaluateAccountOnboarding } from "@/lib/auth/onboarding";
import { createFakeSupabase, seedCompletedAccount } from "./fakeSupabase";

// Mock coverage: a stateful local stub, not real Supabase/PostgREST.
// Bug 12: the /jobs gate needs to tell "this account has not finished onboarding" apart from
// "we could not read the account". The first sends a user back to onboarding; the second must not.
describe("evaluateAccountOnboarding", () => {
  it("fresh account -> incomplete", async () => {
    const db = createFakeSupabase();
    expect(await evaluateAccountOnboarding(db.client, "u-new")).toBe("incomplete");
  });

  it("finished account -> completed", async () => {
    const db = createFakeSupabase();
    seedCompletedAccount(db, "u-done");
    expect(await evaluateAccountOnboarding(db.client, "u-done")).toBe("completed");
  });

  it("deletion tombstone keeps the account out of completed", async () => {
    const db = createFakeSupabase();
    seedCompletedAccount(db, "u-del");
    db.insert("deleted_account_tombstones", { user_id: "u-del" });
    expect(await evaluateAccountOnboarding(db.client, "u-del")).toBe("incomplete");
  });

  it("a profile read that fails is unknown, not incomplete", async () => {
    const db = createFakeSupabase({ failTables: { profiles: { message: "connection reset" } } });
    expect(await evaluateAccountOnboarding(db.client, "u-blip")).toBe("unknown");
  });

  it("a failed profile read still completes when another source shows a finished account", async () => {
    const db = createFakeSupabase({ failTables: { profiles: { message: "connection reset" } } });
    db.insert("candidate_profiles", { user_id: "u-resume", skills: ["typescript"], deleted_at: null });
    // Since 26 Dec 2026 a finished account also holds the preferences its feed is built from; without that row this
    // fixture would be the resume-only account the 16 Dec regression produced.
    db.insert("user_preferences", { user_id: "u-resume", onboarding_completed: true, roles: ["Engineer"], deleted_at: null });
    expect(await evaluateAccountOnboarding(db.client, "u-resume")).toBe("completed");
  });

  it("the boolean view keeps its old meaning: unknown is not completed", async () => {
    const db = createFakeSupabase({ failTables: { profiles: { message: "connection reset" } } });
    expect(await checkAccountOnboardingCompleted(db.client, "u-blip")).toBe(false);
  });
});
