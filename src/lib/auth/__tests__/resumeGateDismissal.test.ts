// A reader who deletes their own resume keeps the feed, unpersonalised (30 Dec 2026).
//
// The gate reads three stores for "does a resume exist" and sends a COMPLETED account with none of them to
// /onboarding?step=2&requireResume=1. So closing the last door on delete would have turned "your feed is no longer
// personalised" into "you cannot see jobs" - a paying reader locked out by their own delete.
//
// The fixtures come from the shared in-memory stub rather than a hand-rolled fake: the first version of this file rolled
// its own, which had no `.is()` and answered "unknown" for every case, so all four cells proved the same branch. A probe
// whose only test is the branch where it fails is not tested - the first cell here proves it reads the column when the
// column is there.
import { describe, it, expect, beforeEach } from "vitest";
import { createFakeSupabase } from "./fakeSupabase";
import { evaluateResumeGate } from "@/lib/auth/resumeGate";

const USER = "11111111-2222-3333-4444-555555555555";

const account = (opts: { dismissedAt?: string | null; resume?: boolean } = {}) => {
  const db = createFakeSupabase();
  db.insert("user_preferences", {
    user_id: USER,
    onboarding_completed: true,
    roles: ["Engineer"],
    deleted_at: null,
    ...(opts.dismissedAt ? { resume_dismissed_at: opts.dismissedAt } : {}),
  });
  if (opts.resume) {
    db.insert("onboarding_resume_uploads", { user_id: USER, storage_path: `${USER}/resume.pdf` });
    db.insert("onboarding_resume_profiles", {
      user_id: USER,
      parse_status: "parsed",
      source_storage_path: `${USER}/resume.pdf`,
    });
  }
  return db;
};

describe("the dismissal probe", () => {
  it("reads the column when the column is there", async () => {
    // The positive fixture, first: without it the negative case below proves only that a failed read fails.
    const db = account({ dismissedAt: "2026-12-30T09:00:00.000Z" });
    expect(await evaluateResumeGate(db.client, USER)).toBe("dismissed");
  });
});

describe("a resume the reader deleted themselves", () => {
  it("is a dismissal, not a missing resume", async () => {
    expect(await evaluateResumeGate(account({ dismissedAt: "2026-12-30T09:00:00.000Z" }).client, USER)).toBe("dismissed");
  });

  it("a reader who never had a resume is still sent to onboarding", async () => {
    // The marker must not become "anyone with no resume gets in": with no dismissal recorded the gate answers missing.
    expect(await evaluateResumeGate(account().client, USER)).toBe("missing");
  });

  it("a deploy before the migration records no dismissal and keeps today's behaviour", async () => {
    const db = account({ dismissedAt: "2026-12-30T09:00:00.000Z" });
    db.setFailTable("user_preferences", { code: "42703", message: 'column "resume_dismissed_at" does not exist' });
    expect(await evaluateResumeGate(db.client, USER)).toBe("missing");
  });

  it("a resume that is present still wins, dismissal or not", async () => {
    const db = account({ dismissedAt: "2026-12-30T09:00:00.000Z", resume: true });
    expect(await evaluateResumeGate(db.client, USER)).toBe("present");
  });
});
