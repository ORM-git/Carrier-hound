// A reader who deletes their own resume keeps the feed, unpersonalised (30 Dec 2026).
//
// The gate reads three stores for "does a resume exist" and sends a COMPLETED account with none of them to
// /onboarding?step=2&requireResume=1. So clearing the resume on delete would lock a paying reader out of the product -
// "your feed is no longer personalised" turning into "you cannot see jobs". The delete records the dismissal, and the
// gate reads that as an answer rather than an unfinished account.
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  candidate: null as any,
  upload: null as any,
  profile: null as any,
  dismissedAt: null as string | null,
  prefsColumnMissing: false,
}));

vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({}) }));

function admin() {
  const from = (table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        if (table === "candidate_profiles") return { data: state.candidate, error: null };
        if (table === "onboarding_resume_uploads") return { data: state.upload, error: null };
        if (table === "onboarding_resume_profiles") return { data: state.profile, error: null };
        if (table === "user_preferences") {
          if (state.prefsColumnMissing) {
            return { data: null, error: { code: "42703", message: 'column "resume_dismissed_at" does not exist' } };
          }
          return { data: state.dismissedAt ? { resume_dismissed_at: state.dismissedAt } : { resume_dismissed_at: null }, error: null };
        }
        return { data: null, error: null };
      },
    };
    return chain;
  };
  return { from };
}

let evaluateResumeGate: (adminClient: any, userId: string) => Promise<string>;
beforeEach(async () => {
  state.candidate = null;
  state.upload = null;
  state.profile = null;
  state.dismissedAt = null;
  state.prefsColumnMissing = false;
  evaluateResumeGate = (await import("@/lib/auth/resumeGate")).evaluateResumeGate;
});

describe("a resume the reader deleted themselves", () => {
  it("is a dismissal, not a missing resume", async () => {
    state.dismissedAt = "2026-12-30T09:00:00.000Z";
    expect(await evaluateResumeGate(admin(), "u-1")).toBe("dismissed");
  });

  it("a reader who never had a resume is still sent to onboarding", async () => {
    // The marker must not become "anyone with no resume gets in": with no dismissal recorded, the gate answers missing.
    expect(await evaluateResumeGate(admin(), "u-1")).toBe("missing");
  });

  it("a deploy before the migration records no dismissal and keeps today's behaviour", async () => {
    state.prefsColumnMissing = true;
    expect(await evaluateResumeGate(admin(), "u-1")).toBe("missing");
  });

  it("a resume that is present still wins, dismissal or not", async () => {
    state.dismissedAt = "2026-12-30T09:00:00.000Z";
    state.profile = { parse_status: "parsed", source_storage_path: "u-1/r.pdf" };
    state.upload = { storage_path: "u-1/r.pdf" };
    expect(await evaluateResumeGate(admin(), "u-1")).toBe("present");
  });
});
