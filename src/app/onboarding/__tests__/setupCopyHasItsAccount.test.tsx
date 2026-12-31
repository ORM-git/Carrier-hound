// @vitest-environment jsdom
/**
 * Setup saved the browser copy of the answers without the id of the account they belong to (31 Dec 2026), so the id of
 * the account that used the browser before stayed beside them. When that account came back and its preferences read
 * failed, it got the other account's answers, and its next save wrote them into its own row.
 *
 * The setup page, the read and the save here are the real ones. The database, the network, the sign-in and the pickers of
 * the first step are stand-ins.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const OLDER = "older-account";
const NEWER = "newer-account";
const COPY = "careermonke_preferences";
const OWNER = "careermonke_preferences_owner";

const db = vi.hoisted(() => ({ signedInAs: "", rows: new Map<string, any>(), readFails: false }));

/** `user_preferences` with its row rule: a session reads and writes its own row only. */
const client = vi.hoisted(() => () => ({
  from: (table: string) => {
    let id = "", write: any = null, tombstone = false;
    const run = () => {
      if (table !== "user_preferences") return { data: null, error: null };
      if (write) {
        if ((write.user_id ?? id) !== db.signedInAs) return { data: null, error: { code: "42501", message: "row-level security" } };
        db.rows.set(db.signedInAs, { ...db.rows.get(db.signedInAs), ...write });
        return { data: null, error: null };
      }
      if (tombstone) return { data: null, error: null };
      if (db.readFails) return { data: null, error: { code: "57014", message: "statement timeout" } };
      return { data: id === db.signedInAs ? db.rows.get(id) ?? null : null, error: null };
    };
    const q: any = {
      select: () => q, is: () => q, limit: () => q, not: () => { tombstone = true; return q; },
      eq: (_c: string, v: string) => { id = v; return q; },
      upsert: (w: any) => { write = w; return q; }, update: (w: any) => { write = w; return q; },
      maybeSingle: async () => run(), then: (ok: any, no: any) => Promise.resolve().then(run).then(ok, no),
    };
    return q;
  },
  auth: {
    getSession: async () => ({ data: { session: { access_token: "token", user: { id: db.signedInAs } } } }),
    getUser: async () => ({ data: { user: { id: db.signedInAs } }, error: null }),
  },
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: client }));

const router = { replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams() }));
const hardNavigate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/navigation/hardNavigate", () => ({ hardNavigate }));
vi.mock("@/lib/billing/ownedPlan", () => ({ getOwnedPlan: vi.fn() }));
vi.mock("@/lib/onboarding/commitResumeFacts", () => ({ commitParsedResumeFacts: async () => true }));
vi.mock("@/lib/auth/onboarding", () => ({ checkAccountOnboardingCompleted: async () => false, markAccountOnboardingCompleted: async () => undefined }));
vi.mock("@/config/onboarding", () => ({ isOnboardingActive: () => true, isOnboardingStep2EnabledClient: () => false }));
vi.mock("@/components/onboarding/OnboardingStep1", () => ({
  default: (p: any) => (
    <div>
      <button onClick={() => { p.onToggleRole("Product Designer"); p.onSelectCountry({ code: "DE", name: "Germany" }); }}>answer</button>
      <button onClick={p.onNext}>next</button>
    </div>
  ),
}));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/lib/auth/session", async (original) => ({
  ...(await original<typeof import("@/lib/auth/session")>()),
  getAuthUser: async () => ({ id: db.signedInAs, email: `${db.signedInAs}@example.com` }),
}));

import OnboardingPage from "@/app/onboarding/page";
import { getUserPreferences, saveUserPreferences } from "@/lib/auth/session";

const row = (id: string, roles: string[], country: string, code: string) => ({
  user_id: id, roles, categories: [], employment_types: ["Full-time"], locations: [country], remote_preference: "remote",
  work_auth: null, country, country_code: code, onboarding_completed: false, eligibility_filter: true, updated_at: "2026-12-31T00:00:00Z",
});

/** The setup page, from its first step to the exit to /jobs. `network` says whether its request reaches the server. */
async function doSetup(network: "up" | "down") {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== "/api/onboarding" || network === "down") throw new TypeError("Failed to fetch");
    const sent = JSON.parse(String(init?.body));
    db.rows.set(db.signedInAs, row(db.signedInAs, sent.roles, sent.country, sent.countryCode));
    return new Response(JSON.stringify({ preferences: { roles: sent.roles, categories: [], employmentTypes: sent.employmentTypes, locations: [sent.country], country: sent.country, countryCode: sent.countryCode, workAuth: sent.workAuth, remotePreference: sent.remotePreference } }), { status: 200 });
  }));
  render(<OnboardingPage />);
  fireEvent.click(await screen.findByText("answer"));
  fireEvent.click(screen.getByText("next"));
  fireEvent.click(await screen.findByTestId("btn-onboarding-finish"));
  await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith("/jobs"), { timeout: 3000 });
  cleanup();
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  db.rows.clear();
  db.readFails = false;
  hardNavigate.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const inBrowser = () => ({ account: localStorage.getItem(OWNER), roles: JSON.parse(localStorage.getItem(COPY) ?? "{}").roles });

/** 1. The older account uses this browser. 2. Its session ends without our sign-out, and a new account does setup here. */
async function olderThenNewSetup(network: "up" | "down") {
  db.signedInAs = OLDER;
  db.rows.set(OLDER, row(OLDER, ["QA Engineer"], "India", "IN"));
  await getUserPreferences(OLDER);
  expect(inBrowser()).toEqual({ account: OLDER, roles: ["QA Engineer"] });
  db.signedInAs = NEWER;
  await doSetup(network);
  expect(db.rows.get(NEWER).roles).toEqual(["Product Designer"]);
}

describe.each(["up", "down"] as const)("a new account does setup in the older account's browser, network %s", (network) => {
  it("the older account signs in again and its read fails: its next save does not carry the new account's answers", async () => {
    await olderThenNewSetup(network);
    db.signedInAs = OLDER;
    db.readFails = true;
    const read = await getUserPreferences(OLDER);
    await saveUserPreferences({ ...read, minSalary: 5 }, OLDER);
    const saved = db.rows.get(OLDER);
    expect(saved.min_salary, "the save itself went through").toBe(5);
    expect(saved.roles).not.toContain("Product Designer");
    expect(saved.locations).not.toContain("Germany");
    expect([saved.country, saved.country_code]).toEqual(["India", "IN"]);
  });

  it("the copy that setup leaves carries the new account's id, and serves that account when its own read fails", async () => {
    await olderThenNewSetup(network);
    expect(inBrowser()).toEqual({ account: NEWER, roles: ["Product Designer"] });
    db.readFails = true;
    expect((await getUserPreferences(NEWER)).roles).toEqual(["Product Designer"]);
  });
});

describe("the copy and the account id are written together", () => {
  const answers = { roles: ["Product Designer"], locations: ["Germany"] } as any;
  beforeEach(() => {
    db.readFails = true;
    localStorage.setItem(COPY, JSON.stringify({ roles: ["QA Engineer"], locations: ["India"] }));
    localStorage.setItem(OWNER, OLDER);
  });

  it("a save from the filters or settings writes both", async () => {
    db.signedInAs = NEWER;
    await saveUserPreferences(answers, NEWER);
    expect(inBrowser()).toEqual({ account: NEWER, roles: ["Product Designer"] });
  });

  it("a copy with no account to name leaves no id, so nobody gets it", async () => {
    await saveUserPreferences(answers, undefined);
    expect(inBrowser().account).toBeNull();
    expect((await getUserPreferences(OLDER)).roles).toEqual([]);
  });

  it("the browser refuses to store the id: the older account does not get the new copy", async () => {
    const set = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === OWNER) throw new DOMException("full", "QuotaExceededError");
      set.call(this, key, value);
    });
    db.signedInAs = NEWER;
    await saveUserPreferences(answers, NEWER);
    full.mockRestore();
    expect((await getUserPreferences(OLDER)).roles).toEqual([]);
  });
});
