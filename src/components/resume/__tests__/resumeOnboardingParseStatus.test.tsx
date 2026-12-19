// @vitest-environment jsdom
/**
 * Owner walk, 19 Dec: the PDF that onboarding accepted and the feed scored from (68/68/68/56/56/56/50, nothing "Not
 * scored yet") was described on /resume as "the file is saved, but its details were not confirmed". Same file, two
 * surfaces, opposite stories. The page read the onboarding door's file pointer and dropped its `usable` flag, so a
 * parsed resume was shown as unread.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ presence: { hasUpload: false, usable: false, storagePath: null as string | null } }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  usePathname: () => "/resume",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={href} {...p}>{children}</a> }));
vi.mock("@/components/billing/ProUpgradeScreen", () => ({ default: ({ subtitle }: any) => <p>{subtitle}</p> }));
vi.mock("@/lib/ai/groq", () => ({ getGroqApiKey: () => null, extractResumeFactsWithGroq: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "u" }), getCurrentUser: async () => ({ id: "u" }) }));
vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => null,
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: vi.fn(),
  getLatestResumeFile: async () => null,
}));
vi.mock("@/lib/resume/presence", () => ({ fetchOnboardingResumePresence: async () => h.presence }));
const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import ResumePage from "@/app/resume/page";

beforeEach(() => {
  Object.values(ph).forEach((f) => f.mockReset());
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("/resume tells the truth about a resume onboarding already read", () => {
  it("does not call a parsed onboarding upload unconfirmed", async () => {
    h.presence = { hasUpload: true, usable: true, storagePath: "u/onboarding/resume_a_backend.pdf" };
    render(<ResumePage />);
    const status = await screen.findByTestId("resume-empty-status");
    expect(status.textContent).toMatch(/we read this file when you uploaded it during setup/i);
    expect(document.body.textContent).not.toMatch(/details were not confirmed/i);
  });

  it("still says the details were not confirmed when the parse did not land", async () => {
    h.presence = { hasUpload: true, usable: false, storagePath: "u/onboarding/resume.pdf" };
    render(<ResumePage />);
    const status = await screen.findByTestId("resume-empty-status");
    expect(status.textContent).toMatch(/details were not confirmed/i);
  });
});
