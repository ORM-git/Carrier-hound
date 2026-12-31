// @vitest-environment jsdom
/**
 * Row 409, at the page: a reader whose resume read failed was told "Upload your resume to get the score." The two reads
 * behind that sentence are the resume page's store and the onboarding store. Each can fail alone.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

// The real resume modules run against this client, so a cell says which table fails and not what the page should think.
const NONE = async () => ({ data: null, error: null });
const DOWN = async () => ({ data: null, error: { message: "statement timeout" } });
const tables: Record<string, () => Promise<unknown>> = {};
let sessionReadThrows = false;
vi.mock("@/lib/supabase/client", async () => {
  const base = (await import("./jobsHarness")).supabaseClientMock().createClient();
  return {
    createClient: () => ({
      auth: { ...base.auth, getSession: async () => {
        if (sessionReadThrows) throw new Error("session read");
        return { data: { session: h.user ? { user: h.user } : null }, error: null };
      } },
      from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: () => (tables[table] ?? NONE)() }) }) }),
    }),
  };
});

import JobsPage from "@/app/jobs/page";
import { clearCandidateProfileMemoryCache } from "@/lib/resume/storage";

const PROMPT = /Upload your resume/i;
const unscored = (basis = "not-computed") => async () =>
  page([fixtureJob(1, { matchScore: null, scoreBasis: basis } as any)], false, 1);
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await flush(); });
};
async function open() {
  render(<JobsPage />);
  await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
  await settle();
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  clearCandidateProfileMemoryCache();
  sessionReadThrows = false;
  for (const table of Object.keys(tables)) delete tables[table];
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-resume-read", email: "fixture@example.invalid" };
  h.transport = unscored();
});
afterEach(cleanup);

describe("a reader whose resume read failed is not told to upload one", () => {
  it.each(["candidate_profiles", "onboarding_resume_uploads", "onboarding_resume_profiles"])("when only %s does not answer", async (table) => {
    tables[table] = DOWN;
    await open();
    expect(document.body.textContent).not.toMatch(PROMPT);
  });

  it("while the onboarding store has not answered yet", async () => {
    tables.onboarding_resume_uploads = () => new Promise(() => {});
    await open();
    expect(document.body.textContent).not.toMatch(PROMPT);
  });

  it("and a reader with no resume gets their own state when the first read hangs and the second answers (row 504)", async () => {
    let reads = 0;
    tables.onboarding_resume_uploads = () => (reads++ === 0 ? new Promise(() => {}) : NONE());
    await open();
    expect(screen.queryAllByTestId("card-score-preview")).toHaveLength(0);
    await waitFor(() => expect(screen.getAllByTestId("card-score-preview").length).toBeGreaterThan(0), { timeout: 6000 });
  }, 15000);

  it("when loading the page's context breaks after the resume was found", async () => {
    tables.onboarding_resume_uploads = async () => ({ data: { storage_path: "fx/r.pdf" }, error: null });
    tables.onboarding_resume_profiles = async () => ({ data: { parse_status: "parsed", source_storage_path: "fx/r.pdf" }, error: null });
    h.trackerRead = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const apps: any[] = [];
      apps.filter = (() => { delete (apps as any).filter; throw new Error("broken tracker row"); }) as any;
      return apps;
    };
    await open();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    expect(document.body.textContent).not.toMatch(PROMPT);
  });

  it("when the read after a profile update fails", async () => {
    tables.onboarding_resume_uploads = async () => ({ data: { storage_path: "fx/r.pdf" }, error: null });
    tables.onboarding_resume_profiles = async () => ({ data: { parse_status: "parsed", source_storage_path: "fx/r.pdf" }, error: null });
    await open();
    tables.onboarding_resume_uploads = tables.onboarding_resume_profiles = DOWN;
    await act(async () => { window.dispatchEvent(new Event("careermonke_profile_updated")); });
    await settle();
    expect(document.body.textContent).not.toMatch(PROMPT);
  });

  it("when the server's read failed and both of the browser's reads found nothing", async () => {
    h.transport = unscored("read-failed");
    await open();
    expect(document.body.textContent).not.toMatch(PROMPT);
  });

  it("but a reader with no resume is still shown their own state, once both stores have answered", async () => {
    // Re-cut 29 Dec 2026 on the owner's instruction ("Jidhar preview score he udhar upload your resume mat likho."):
    // the card answers this reader with the preview badge now, not with a sentence asking for a resume. The state this
    // cell guards - "answered, so not a failure" - is unchanged; the surface that carries it is.
    await open();
    expect(screen.getAllByTestId("card-score-preview").length).toBeGreaterThan(0);
    expect(screen.queryAllByTestId("card-resume-prompt")).toHaveLength(0);
  });
});

/* The detail is the surface that speaks to a signed-out reader. "Failed" and "loading" both have other words there. */
describe("a signed-out reader is told what they were told before", () => {
  const profileUpdated = async () => {
    await act(async () => { window.dispatchEvent(new Event("careermonke_profile_updated")); });
    await settle();
    expect(screen.getByTestId("mobile-match-resume-prompt").textContent).toMatch(PROMPT);
    expect(screen.getByTestId("desktop-match-resume-prompt").textContent).toMatch(PROMPT);
  };
  beforeEach(() => {
    const job = fixtureJob(1, { matchScore: null, scoreBasis: "not-computed" } as any);
    h.byId = async () => job as any;
    window.history.replaceState(null, "", `/jobs?id=${job.id}`);
  });

  it("on an ordinary visit", async () => {
    h.user = null;
    render(<JobsPage />);
    await settle();
    await profileUpdated();
  });

  it("when their session cannot be read", async () => {
    h.user = null;
    sessionReadThrows = true;
    render(<JobsPage />);
    await settle();
    await profileUpdated();
  });

  it("when they sign out on the page after a read failed", async () => {
    tables.candidate_profiles = DOWN;
    render(<JobsPage />);
    await settle();
    expect(document.body.textContent).not.toMatch(PROMPT);
    h.user = null;
    await profileUpdated();
  });
});
