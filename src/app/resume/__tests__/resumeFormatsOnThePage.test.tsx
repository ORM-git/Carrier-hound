// @vitest-environment jsdom
// Row 186, 20 Dec 2026: the sentence beside the Resume page's upload control promised "PDF, DOCX, TXT or MD" while the
// control itself accepted only .pdf,.docx,.txt, so a reader with a Markdown resume could not choose it. The cells below
// fail if the attribute and the sentence stop reading the same list - which is the shape the row was found in.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { RESUME_ACCEPT_ATTR, RESUME_FORMATS_COPY } from "@/lib/resume/parser";

const h = vi.hoisted(() => ({ profile: null as any, storedFile: null as string | null }));

vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => h.profile,
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: vi.fn(),
  getLatestResumeFile: async () => h.storedFile,
}));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "resume-user", email: "fixture@example.invalid" }) }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/lib/resume/tailor", () => ({ downloadAtsResumeDocx: vi.fn(), downloadAtsResumeText: vi.fn() }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("@/components/resume/MobileResumeDesktopNotice", () => ({ default: () => null }));
vi.mock("@/components/resume/ResumeUploadAndConfirm", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import ResumePage from "@/app/resume/page";

beforeEach(() => {
  localStorage.clear();
  h.profile = null;
  h.storedFile = null;
});
afterEach(() => cleanup());

describe("the formats the Resume page offers", () => {
  it("has a control that accepts every format the sentence names", async () => {
    render(<ResumePage />);
    const input = await waitFor(() => screen.getByLabelText("Choose resume file") as HTMLInputElement);
    expect(input.getAttribute("accept")).toBe(RESUME_ACCEPT_ATTR);
    expect(input.getAttribute("accept")).toContain(".md");
    // The sentence is generated from the same list, so it cannot promise a format the control refuses.
    expect(screen.getByText(new RegExp(RESUME_FORMATS_COPY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeTruthy();
  });
});
