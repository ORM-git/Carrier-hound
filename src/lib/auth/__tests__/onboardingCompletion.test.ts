import { describe, expect, it } from "vitest";
import {
  checkAccountOnboardingCompleted,
  onboardingRedirectFor,
  resolvePostAuthDestination,
  startRedirectFor,
} from "@/lib/auth/onboarding";
import { createFakeSupabase, seedCompletedAccount } from "./fakeSupabase";

// Mock coverage: a stateful local stub, not real Supabase/PostgREST.
const writes = (db: ReturnType<typeof createFakeSupabase>) =>
  db.calls.filter((c) => !c.startsWith("select:"));

describe("a resume uploaded at onboarding Step 2 counts as onboarding work", () => {
  // Changed by instruction (owner, 15 Dec), not for convenience: the gate now asks whether the resume was read
  // (usable), not whether a file is on record (hasUpload). A pointer with no parse row is a file nothing could score,
  // so the reader is sent back through onboarding to replace it rather than into a feed with no resume behind it.
  it("upload pointer with no parse row yet -> not completed, so the reader is asked again", async () => {
    const db = createFakeSupabase();
    db.insert("onboarding_resume_uploads", { user_id: "u-res-1", storage_path: "u-res-1/onboarding/1.pdf" });
    expect(await checkAccountOnboardingCompleted(db.client, "u-res-1")).toBe(false);
    expect(writes(db)).toEqual([]);
  });

  // Changed 26 Dec 2026: the resume is onboarding WORK, and it finishes the account only beside the preferences the
  // feed is built from (src/lib/auth/onboardingSignals.ts, and the incident in
  // __tests__/onboardingPreferencesPrecondition.test.ts). The resume half of this assertion is unchanged; the
  // preferences row is what the account was missing.
  it("parsed onboarding profile with its matching pointer, and the preferences it needs -> completed", async () => {
    const db = createFakeSupabase();
    db.insert("onboarding_resume_uploads", { user_id: "u-res-2", storage_path: "u-res-2/onboarding/2.pdf" });
    db.insert("onboarding_resume_profiles", {
      user_id: "u-res-2",
      parse_status: "parsed",
      source_storage_path: "u-res-2/onboarding/2.pdf",
    });
    db.insert("user_preferences", { user_id: "u-res-2", onboarding_completed: true, roles: ["PM"], deleted_at: null });
    expect(await checkAccountOnboardingCompleted(db.client, "u-res-2")).toBe(true);
  });

  it("parsed onboarding profile with no preferences row -> not completed (the 16 Dec regression)", async () => {
    const db = createFakeSupabase();
    db.insert("onboarding_resume_uploads", { user_id: "u-res-2b", storage_path: "u-res-2b/onboarding/2.pdf" });
    db.insert("onboarding_resume_profiles", {
      user_id: "u-res-2b",
      parse_status: "parsed",
      source_storage_path: "u-res-2b/onboarding/2.pdf",
    });
    expect(await checkAccountOnboardingCompleted(db.client, "u-res-2b")).toBe(false);
  });

  // Changed by instruction (owner, 15 Dec), not for convenience: this assertion used to pin the opposite, and it was
  // green because of the defect it described. A failed parse was counting as work done and waving the reader past
  // onboarding into a feed that cannot score them - measured live at 11 of 47 stored profiles.
  it("a failed parse is a file on record but not work done -> not completed", async () => {
    const db = createFakeSupabase();
    db.insert("onboarding_resume_profiles", {
      user_id: "u-res-3",
      parse_status: "failed",
      failure_reason: "scanned_pdf",
      source_storage_path: "u-res-3/onboarding/3.pdf",
    });
    expect(await checkAccountOnboardingCompleted(db.client, "u-res-3")).toBe(false);
  });

  it("environments without the onboarding tables keep the old answer", async () => {
    const db = createFakeSupabase({
      failTables: {
        onboarding_resume_uploads: { code: "42P01", message: 'relation "onboarding_resume_uploads" does not exist' },
        onboarding_resume_profiles: { code: "42P01", message: 'relation "onboarding_resume_profiles" does not exist' },
      },
    });
    expect(await checkAccountOnboardingCompleted(db.client, "u-res-4")).toBe(false);
  });

  it("an account with no resume anywhere is still not completed", async () => {
    const db = createFakeSupabase();
    expect(await checkAccountOnboardingCompleted(db.client, "u-res-5")).toBe(false);
  });
});

describe("checkAccountOnboardingCompleted", () => {
  it("completed account -> true, without writing anything", async () => {
    const db = createFakeSupabase();
    seedCompletedAccount(db, "u1");
    expect(await checkAccountOnboardingCompleted(db.client, "u1")).toBe(true);
    expect(writes(db)).toEqual([]);
  });

  it("fresh account (no rows) -> false", async () => {
    const db = createFakeSupabase();
    expect(await checkAccountOnboardingCompleted(db.client, "u-new")).toBe(false);
  });

  it("pending or completed deletion tombstone always keeps the old identity out of completed state", async () => {
    const db = createFakeSupabase();
    seedCompletedAccount(db, "u-delete-pending");
    db.insert("deleted_account_tombstones", { user_id: "u-delete-pending" });
    expect(await checkAccountOnboardingCompleted(db.client, "u-delete-pending")).toBe(false);
    // Owner's order, 16 Dec: an unfinished account goes to /start, which sends a paid reader on to onboarding and an
    // unpaid one to the Sign up / View demo choice. The destination still rides along as `next`.
    expect(await resolvePostAuthDestination(db.client, "u-delete-pending", "/jobs?q=remote")).toBe(
      "/start?next=%2Fjobs%3Fq%3Dremote"
    );
  });

  it("older deployments without the optional tombstone table preserve ordinary completion", async () => {
    const db = createFakeSupabase({
      failTables: { deleted_account_tombstones: { code: "42P01", message: "relation deleted_account_tombstones does not exist" } },
    });
    seedCompletedAccount(db, "u-legacy");
    expect(await checkAccountOnboardingCompleted(db.client, "u-legacy")).toBe(true);
  });

  it("partial answers (preferences saved, onboarding_completed=false) -> false", async () => {
    const db = createFakeSupabase();
    db.insert("user_preferences", { user_id: "u2", onboarding_completed: false, roles: ["PM"], deleted_at: null });
    expect(await checkAccountOnboardingCompleted(db.client, "u2")).toBe(false);
  });

  it("legacy substantive profile still counts beside saved preferences (read-only, no self-heal write)", async () => {
    const db = createFakeSupabase();
    db.insert("profiles", { user_id: "u3", full_name: "Legacy User", target_roles: [] });
    db.insert("user_preferences", { user_id: "u3", onboarding_completed: true, roles: ["PM"], deleted_at: null });
    expect(await checkAccountOnboardingCompleted(db.client, "u3")).toBe(true);
    expect(writes(db)).toEqual([]);
    expect(db.rowsOf("profiles")[0].onboarding_completed_at).toBeUndefined();
  });

  it("soft-deleted candidate profile and preferences never count and are never healed into completion", async () => {
    const db = createFakeSupabase();
    db.insert("candidate_profiles", { user_id: "u4", confirmed_at: "2026-11-01", skills: ["a"], deleted_at: "2026-11-20" });
    db.insert("user_preferences", { user_id: "u4", onboarding_completed: true, deleted_at: "2026-11-20" });
    expect(await checkAccountOnboardingCompleted(db.client, "u4")).toBe(false);
    expect(writes(db)).toEqual([]);
    expect(db.rowsOf("profiles")).toEqual([]);
  });

  it("a stub that ignores the deleted_at filter still cannot leak a deleted row (row-level guard)", async () => {
    const db = createFakeSupabase();
    db.insert("user_preferences", { user_id: "u5", onboarding_completed: true, deleted_at: "2026-11-20" });
    const realFrom = db.client.from;
    db.client.from = (t: string) => {
      const b = realFrom(t);
      b.is = () => b; // drop the filter
      return b;
    };
    expect(await checkAccountOnboardingCompleted(db.client, "u5")).toBe(false);
  });

  it("missing deleted_at column (pre-migration) falls back to the unfiltered read for live rows only", async () => {
    const db = createFakeSupabase({ missingDeletedAt: ["user_preferences", "candidate_profiles"] });
    db.insert("user_preferences", { user_id: "u6", onboarding_completed: true, roles: ["PM"] });
    expect(await checkAccountOnboardingCompleted(db.client, "u6")).toBe(true);
    expect(db.calls.filter((c) => c === "select:user_preferences").length).toBe(2);
  });

  it("other schema/query errors are never treated as completion and never fall back", async () => {
    const db = createFakeSupabase({
      failTables: {
        profiles: { code: "42P01", message: "relation public.profiles does not exist" },
        candidate_profiles: { code: "42703", message: "column candidate_profiles.skills does not exist" },
        user_preferences: { code: "57014", message: "canceling statement due to statement timeout" },
      },
    });
    db.insert("user_preferences", { user_id: "u7", onboarding_completed: true, deleted_at: null });
    expect(await checkAccountOnboardingCompleted(db.client, "u7")).toBe(false);
    expect(db.calls.filter((c) => c === "select:user_preferences").length).toBe(1);
  });

  it("invalid input -> false", async () => {
    expect(await checkAccountOnboardingCompleted(null, "u")).toBe(false);
    expect(await checkAccountOnboardingCompleted(createFakeSupabase().client, "")).toBe(false);
  });
});

describe("the demo's resume requirement survives the post-auth hand-offs", () => {
  // Owner, 18 Dec: the requirement lives in the demo arrival's own query, so every builder between sign-in and the
  // onboarding screen has to carry it. These are the two that run after login; the login redirect itself is pinned in
  // paidOnboardingGate.test.ts. Each fails if its builder goes back to rebuilding from the path alone.
  const demoArrival = "/onboarding?requireResume=1&next=%2Fpricing%3Fdemo%3D1";

  it("onboardingRedirectFor keeps it on the demo's own arrival", () => {
    const out = onboardingRedirectFor(demoArrival);
    expect(out).toContain("requireResume=1");
    expect(decodeURIComponent(out)).toContain("next=/pricing?demo=1");
  });

  it("startRedirectFor carries it inside next for an unpaid account", () => {
    const out = startRedirectFor(demoArrival);
    expect(out.startsWith("/start?next=")).toBe(true);
    const carried = decodeURIComponent(out.slice("/start?next=".length));
    expect(carried).toContain("requireResume=1");
  });
});

describe("resolvePostAuthDestination / onboardingRedirectFor", () => {
  // The path a brand-new signup actually takes: /auth/callback calls this in the browser, and the 200 branch is the
  // one it lands in. Nothing covered it before - the three fail-closed branches were tested, so a patch could reroute
  // those and leave the real one returning onboarding, which is exactly what the keeper caught on 16 Dec.
  it("a 200 unfinished status in the browser goes through /start, not onboarding", async () => {
    const realWindow = (globalThis as any).window;
    const realFetch = (globalThis as any).fetch;
    (globalThis as any).window = { location: { href: "https://careermonke.com/auth/callback" } };
    (globalThis as any).fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ onboardingCompleted: false, deletionPending: false }),
    });
    try {
      const client = { auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } };
      expect(await resolvePostAuthDestination(client, "fresh", "/jobs?id=job-1")).toBe(
        "/start?next=%2Fjobs%3Fid%3Djob-1"
      );
    } finally {
      (globalThis as any).window = realWindow;
      (globalThis as any).fetch = realFetch;
    }
  });

  it("a 200 completed status in the browser keeps the destination", async () => {
    const realWindow = (globalThis as any).window;
    const realFetch = (globalThis as any).fetch;
    (globalThis as any).window = { location: { href: "https://careermonke.com/auth/callback" } };
    (globalThis as any).fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ onboardingCompleted: true, deletionPending: false }),
    });
    try {
      const client = { auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } };
      expect(await resolvePostAuthDestination(client, "done", "/jobs?id=job-1")).toBe("/jobs?id=job-1");
    } finally {
      (globalThis as any).window = realWindow;
      (globalThis as any).fetch = realFetch;
    }
  });

  it("completed keeps destination; not completed goes through /start with next kept", async () => {
    const db = createFakeSupabase();
    seedCompletedAccount(db, "done");
    expect(await resolvePostAuthDestination(db.client, "done", "/jobs/saved?x=1")).toBe("/jobs/saved?x=1");
    // /start, not /onboarding: payment comes before preferences (owner, 16 Dec 2026), and /start is where that rule
    // already lives. It decides paid vs unpaid, and the reader's destination travels as its own `next`.
    expect(await resolvePostAuthDestination(db.client, "fresh", "/jobs/saved?x=1")).toBe(
      "/start?next=%2Fjobs%2Fsaved%3Fx%3D1"
    );
  });

  it("unknown user id goes through /start; a /start destination is not nested", async () => {
    const db = createFakeSupabase();
    expect(await resolvePostAuthDestination(db.client, undefined, "/jobs")).toBe("/start?next=%2Fjobs");
    expect(onboardingRedirectFor("/onboarding?next=%2Fprofile")).toBe("/onboarding?next=%2Fprofile");
    expect(onboardingRedirectFor("/onboarding")).toBe("/onboarding");
  });
});
