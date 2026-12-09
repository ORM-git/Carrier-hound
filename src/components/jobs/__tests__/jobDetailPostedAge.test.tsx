// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import JobDetailView from "../JobDetailView";
import type { LiveJob } from "@/lib/jobs/service";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

const base = {
  id: "d1", title: "Engineer", company: "Fixture", location: "Remote", remote: true, remoteScope: "remote",
  salary: "", salary_original: "", category: "engineering", country: "US", type: "Full-time",
  description: "", skills: [], applyUrl: "https://example.test", directSource: true,
} as unknown as LiveJob;

const view = (job: Partial<LiveJob>) =>
  render(<JobDetailView job={{ ...base, ...job } as LiveJob} candidate={null} user={{ id: "u1", email: "a@b.test" } as any} isPro isSaved={false} onSave={() => {}} onApply={() => {}} onBack={() => {}} />);

afterEach(cleanup);

describe("job detail posted age (QA2, 9 Dec)", () => {
  it("no date at all: no dangling separator", () => {
    const { container } = view({ postedAt: undefined, date: undefined } as any);
    expect(container.textContent).not.toContain("·");
  });

  it("a date that exists but does not parse: no dangling separator and no empty pill", () => {
    const { container } = view({ postedAt: "invalid-date-format", date: "invalid-date-format" } as any);
    expect(container.textContent).not.toContain("·");
    expect(container.textContent).not.toMatch(/\s{2,}/);
  });

  it("a feed literal keeps main's wording and is never printed as a bare Today", () => {
    const { container } = view({ postedAt: "today", date: "today" } as any);
    expect(container.textContent).toContain("Posted recently");
    expect(container.textContent).not.toMatch(/Today/);
  });

  it("a real date still renders the age next to the company", () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const { container } = view({ postedAt: twoHoursAgo } as any);
    expect(container.textContent).toContain("2 hours ago");
  });
});
