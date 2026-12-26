// @vitest-environment jsdom
/**
 * Row 144: onboarding said "We read ...", and minutes later /profile showed no skills, no experience and 0% for the same
 * file. One fake database holds the rows the upload really leaves, and each surface is asked about that one file.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { selectColumnsError } from "@/lib/__tests__/helpers/supabaseColumns";

const db = vi.hoisted(() => ({ tables: {} as Record<string, any>, files: [] as any[], failing: new Set<string>() }));
const client = vi.hoisted(() => ({
  auth: { getSession: async () => ({ data: { session: { user: { id: "u-1" } } } }), getUser: async () => ({ data: { user: { id: "u-1" } } }) },
  storage: { from: () => ({ list: async () => ({ data: db.files, error: null }) }) },
  from: (table: string) => {
    let columns = "";
    const b: any = {
      select: (list: string) => ((columns = list), b),
      eq: () => b,
      maybeSingle: async () => {
        const error = db.failing.has(table) ? { code: "57014", message: "timeout" } : selectColumnsError(table, columns);
        return error ? { data: null, error } : { data: db.tables[table] ?? null, error: null };
      },
      upsert: async (row: any) => ((db.tables[table] = { ...db.tables[table], ...row }), { error: null }),
    };
    return b;
  },
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => client }));
vi.mock("next/navigation", () => {
  const router = { replace: () => {}, push: () => {} };
  return { useRouter: () => router, useSearchParams: () => new URLSearchParams(), usePathname: () => "/profile" };
});
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: false, isDefinitive: true, status: "none" }) }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "u-1", email: "r@example.invalid", user_metadata: {} }), getCurrentUser: async () => ({ id: "u-1" }) }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/components/profile/ProfileDrawers", () => ({ default: () => null }));
vi.mock("@/components/profile/MobileProfileSources", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import ProfilePage from "@/app/profile/page";
import ResumePage from "@/app/resume/page";
import { describeResumeParse } from "@/components/onboarding/OnboardingStep2";
import { syncParsedResumeFactsAtCommit } from "@/lib/auth/onboarding";
import { saveOnboardingContact, summarizeOutcome } from "@/lib/onboarding/resumeParse";
import { clearCandidateProfileMemoryCache, getCandidateProfile, getOnboardingResumeFacts } from "@/lib/resume/storage";

const FILE = "u-1/onboarding/resume.pdf";
const READ = {
  jobTitles: ["Backend Engineer"],
  skills: ["Python", "SQL", "Docker", "React"],
  yearsOfExperience: 5,
  education: [{ degree: "BSc Computer Science", institution: "State College", year: "2019" }],
  location: "Pune, India",
  preferredRoles: ["Backend Engineer"],
};

/** The rows POST /api/onboarding/resume leaves, in its order: the pointer, the parse, then the contact details. */
async function upload(status: "parsed" | "failed") {
  db.tables.onboarding_resume_uploads = { storage_path: FILE };
  db.tables.onboarding_resume_profiles = {
    parse_status: status, source_storage_path: FILE, parsed_at: "2026-12-26T10:00:00.000Z", profile: status === "parsed" ? READ : {},
  };
  if (status === "parsed") await saveOnboardingContact(client, "u-1", { email: "r@example.invalid", phone: "+91 90000 00000" });
}

beforeEach(() => {
  db.tables = {};
  db.files = [];
  db.failing.clear();
  localStorage.clear();
  clearCandidateProfileMemoryCache();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("one resume file has one parse verdict on every surface (row 144)", () => {
  it("before Finish: onboarding, /resume and /profile all say that the file was read", async () => {
    await upload("parsed");
    expect(describeResumeParse(summarizeOutcome({ status: "parsed", source: "rules", failureReason: null, profile: READ } as any, true)))
      .toContain("4 skills");

    render(<ResumePage />);
    await waitFor(() => expect(screen.getByTestId("resume-empty-status").textContent).toMatch(/we read this file/i));
    cleanup();

    render(<ProfilePage />);
    await waitFor(() => expect(screen.getByText("Skills (4)")).toBeTruthy());
    expect(screen.getAllByText("Backend Engineer").length).toBeGreaterThan(0);
    expect(screen.getByText("BSc Computer Science")).toBeTruthy();
    expect(screen.getByText("75%")).toBeTruthy();
  });

  it("Finish copies the resume, although the upload already wrote the reader's email and phone", async () => {
    await upload("parsed");
    await expect(syncParsedResumeFactsAtCommit(client, "u-1")).resolves.toBe("updated");
    const profile = await getCandidateProfile("u-1");
    expect(profile?.confirmedAt).toBeTruthy();
    expect(profile?.skills).toEqual(READ.skills);
    expect(profile?.experience.map((entry) => entry.role)).toEqual(["Backend Engineer"]);
    expect(profile?.phone).toBe("+91 90000 00000");
  });

  it("an older file in the bucket does not turn a parsed resume into an unconfirmed one", async () => {
    await upload("parsed");
    db.files = [{ id: "f1", name: "1700000000_old.pdf" }];
    render(<ResumePage />);
    await waitFor(() => expect(screen.getByTestId("resume-empty-status").textContent).toMatch(/we read this file/i));
  });

  it("a file that did not parse is unread on both pages", async () => {
    await upload("failed");
    render(<ResumePage />);
    await waitFor(() => expect(screen.getByTestId("resume-empty-status").textContent).toMatch(/details were not confirmed/i));
    await expect(getOnboardingResumeFacts("u-1")).resolves.toBeNull();
  });

  it("a confirmed profile that failed to load is never replaced by the onboarding facts", async () => {
    await upload("parsed");
    db.tables.candidate_profiles = { confirmed_at: "2026-12-26T11:00:00.000Z" };
    await expect(getOnboardingResumeFacts("u-1")).resolves.toBeNull();
    db.failing.add("candidate_profiles");
    await expect(getOnboardingResumeFacts("u-1")).resolves.toBeNull();
  });
});
