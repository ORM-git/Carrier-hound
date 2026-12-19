// @vitest-environment jsdom
/**
 * Owner walk, 19 Dec: pressing "+ Add Resume" with a resume already on the account left one row before and one row
 * after - the new file replaced the primary. The account stores one profile, so the button may not promise an
 * addition it cannot make: with a resume on file it says what it does.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ profile: null as any }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }), usePathname: () => "/resume", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={href} {...p}>{children}</a> }));
vi.mock("@/components/billing/ProUpgradeScreen", () => ({ default: ({ subtitle }: any) => <p>{subtitle}</p> }));
vi.mock("@/lib/ai/groq", () => ({ getGroqApiKey: () => null, extractResumeFactsWithGroq: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: "u" }), getCurrentUser: async () => ({ id: "u" }) }));
vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => h.profile,
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: vi.fn(),
  getLatestResumeFile: async () => null,
}));
const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import ResumePage from "@/app/resume/page";

const EMPTY = { name: "", email: "", phone: "", headline: "", skills: [], experience: [], education: [], certifications: [], updatedAt: "2026-12-11" };

beforeEach(() => {
  Object.values(ph).forEach((f) => f.mockReset());
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("the resume upload entry point says what it does", () => {
  it("says Replace resume when the account already has one, because the press replaces it", async () => {
    h.profile = { ...EMPTY, name: "Priya Sharma", skills: ["SEO"], confirmedAt: "2026-12-01" };
    render(<ResumePage />);
    const button = await screen.findByTestId("upload-resume-button");
    expect(button.textContent).toMatch(/replace resume/i);
    expect(button.textContent).not.toMatch(/add resume/i);
    // And it says so on the control itself, not only in the list underneath.
    expect(button.getAttribute("title")).toMatch(/replaces your current primary resume/i);
  });

  it("still says Add Resume when there is nothing to replace", async () => {
    h.profile = null;
    render(<ResumePage />);
    const button = await screen.findByTestId("upload-resume-button").catch(() => null);
    // With no profile the page shows its empty state, whose own control keeps the plain label.
    if (button) {
      expect(button.textContent).toMatch(/add resume/i);
    } else {
      expect((await screen.findByTestId("empty-upload-resume-button")).textContent).toMatch(/upload resume/i);
    }
  });
});
