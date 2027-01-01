// @vitest-environment jsdom
// Owner, 29 Dec 2026: "resume section ko lock kardo". The resume page is a Pro surface, and a Free reader who asks
// for it is handed to the pricing page with /resume as the way back - the same exit the tracker takes, which is the
// pattern this copies rather than a second lock style.
//
// The divergence is deliberate and pinned here (main, 29 Dec 2026): /resume fails OPEN. Only a plan read that came
// back and said Free redirects; an unknown plan serves the page. Failing closed would tell a paying Pro reader to
// buy what they already own, which is the more expensive mistake.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  pro: { isPro: false, isDefinitive: true } as any,
  user: { id: "resume-user", email: "fixture@example.invalid" } as any,
  replace: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: h.replace, push: h.push }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => h.user }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => h.pro }));
vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => null,
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: vi.fn(),
  getLatestResumeFile: async () => null,
}));
vi.mock("@/lib/resume/presence", () => ({ fetchOnboardingResumePresence: async () => false }));
vi.mock("@/lib/resume/parser", () => ({
  MAX_RESUME_UPLOAD_BYTES: 5 * 1024 * 1024,
  RESUME_ACCEPT_ATTR: ".pdf,.docx,.txt",
  RESUME_FORMATS_COPY: "PDF, DOCX or TXT",
}));
vi.mock("@/lib/resume/tailor", () => ({
  downloadAtsResumeDocx: vi.fn(),
  downloadAtsResumeText: vi.fn(),
}));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({
  default: ({ children }: any) => <div>{children}</div>,
}));
vi.mock("@/components/resume/MobileResumeDesktopNotice", () => ({ default: () => null }));
vi.mock("@/components/resume/ResumeUploadAndConfirm", () => ({ default: () => null }));
vi.mock("@/components/ui/ConfirmDialog", () => ({ default: () => null }));

import ResumePage from "@/app/resume/page";
import ManualResumePage from "@/app/resume/manual/page";

beforeEach(() => {
  h.pro = { isPro: false, isDefinitive: true };
  h.user = { id: "resume-user", email: "fixture@example.invalid" };
  h.replace.mockClear();
});
afterEach(cleanup);

describe("who reaches the resume page", () => {
  it("sends a Free reader to the pricing page and back to /resume", async () => {
    render(<ResumePage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/pricing?next=%2Fresume&from=resume"));
  });

  it("keeps a Pro reader on the page", async () => {
    h.pro = { isPro: true, isDefinitive: true };
    render(<ResumePage />);
    // The page's own content, not the paywall. Nothing about the plan may send a Pro reader to pricing.
    await waitFor(() => expect(screen.queryByTestId("desktop-resume-tools")).not.toBeNull());
    expect(h.replace).not.toHaveBeenCalledWith(expect.stringContaining("/pricing"));
  });

  // Fail open. The billing read has not answered, so the page draws and nobody is sold anything. This is the cell
  // that separates this gate from the tracker's, and deleting the `isProDefinitive` condition below is what reds it.
  it("serves the page when the plan has not answered, rather than selling", async () => {
    h.pro = { isPro: false, isDefinitive: false };
    render(<ResumePage />);
    await waitFor(() => expect(screen.queryByTestId("desktop-resume-tools")).not.toBeNull());
    expect(h.replace).not.toHaveBeenCalledWith(expect.stringContaining("/pricing"));
  });

  // The manual route is the same benefit one URL over: it produces a resume, which produces a score. A gate on /resume
  // that left this open would be a false lock, and a typed URL does not need an entry point (main, 29 Dec 2026).
  it("sends a Free reader off the manual entry route too, and back to it", async () => {
    render(<ManualResumePage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/pricing?next=%2Fresume%2Fmanual&from=resume"));
  });

  it("keeps a Pro reader on the manual entry route", async () => {
    h.pro = { isPro: true, isDefinitive: true };
    render(<ManualResumePage />);
    await waitFor(() => expect(screen.queryByText("Resume details")).not.toBeNull());
    expect(h.replace).not.toHaveBeenCalledWith(expect.stringContaining("/pricing"));
  });

  // Fail open on this route as well: the read has not answered, so nothing is sold.
  it("serves the manual entry route when the plan has not answered", async () => {
    h.pro = { isPro: false, isDefinitive: false };
    render(<ManualResumePage />);
    await waitFor(() => expect(screen.queryByText("Resume details")).not.toBeNull());
    expect(h.replace).not.toHaveBeenCalledWith(expect.stringContaining("/pricing"));
  });

  it("still sends a signed-out visitor to sign in and back to /resume", async () => {
    h.user = null;
    render(<ResumePage />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/login?returnTo=/resume"));
  });
});
