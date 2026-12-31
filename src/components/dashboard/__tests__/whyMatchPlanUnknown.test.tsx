// @vitest-environment jsdom
// 14 Dec: WhyMatchPanel treated isPro === undefined (the plan answer is not known yet) as Pro, so a Free reader whose
// billing read had not landed saw the Pro AI controls. Unknown is now silent: no Pro chrome and no locked CTA in that
// window, and the real state renders once the answer is definitive.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={typeof href === "string" ? href : "/"} {...rest}>
      {children}
    </a>
  ),
}));

import WhyMatchPanel from "@/components/dashboard/WhyMatchPanel";

const job = {
  id: "fx-1",
  title: "Fixture Analyst 1",
  company: "Fixturecorp 1",
  location: "Bengaluru, Karnataka, India",
  salary: "₹12L - ₹18L",
  description: "FIXTURE description.",
  skills: ["SQL"],
  applyUrl: "https://careers.fixture-1.invalid/apply",
  matchScore: 77,
} as any;
const candidate = { confirmedAt: "2026-01-01T00:00:00.000Z", skills: ["SQL"] } as any;

afterEach(() => cleanup());

// Explain with AI is removed for every plan (owner, 31 Dec 2026): no button, no upsell link.
const aiEntry = () => screen.queryByText(/with AI/i) || document.querySelector('a[href="/pricing"]');
const lockIcon = () => document.querySelector(".lucide-lock");

describe("unknown plan in the why-match panel", () => {
  it("isPro undefined: no lock and no AI entry", () => {
    render(<WhyMatchPanel job={job} candidate={candidate} isPro={undefined} />);
    expect(aiEntry()).toBeNull();
    // The Apply pill must not carry the lock either: that is the same wrong claim in the other direction.
    expect(lockIcon()).toBeNull();
  });

  it("definitive Free: the lock renders, with no AI upsell", () => {
    render(<WhyMatchPanel job={job} candidate={candidate} isPro={false} />);
    expect(aiEntry()).toBeNull();
    expect(lockIcon()).toBeTruthy();
  });

  it("definitive Pro: nothing is locked, no AI button, and the job's own summary stays", () => {
    render(<WhyMatchPanel job={job} candidate={candidate} isPro={true} />);
    expect(aiEntry()).toBeNull();
    expect(screen.getByTestId("deterministic-job-summary").textContent).toContain("FIXTURE description.");
    expect(lockIcon()).toBeNull();
  });
});
