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

const lockedCta = () => screen.queryByTestId("why-match-explain-pro-lock");
const proCta = () => screen.queryByTestId("explain-with-ai-button");
const lockIcon = () => document.querySelector(".lucide-lock");

describe("unknown plan in the why-match panel", () => {
  it("isPro undefined: neither the Pro control nor the locked CTA", () => {
    render(<WhyMatchPanel job={job} candidate={candidate} isPro={undefined} />);
    expect(proCta()).toBeNull();
    expect(lockedCta()).toBeNull();
    // The Apply pill must not carry the lock either: that is the same wrong claim in the other direction.
    expect(lockIcon()).toBeNull();
  });

  it("definitive Free: the locked CTA and the lock render", () => {
    render(<WhyMatchPanel job={job} candidate={candidate} isPro={false} />);
    expect(lockedCta()).toBeTruthy();
    expect(lockIcon()).toBeTruthy();
  });

  it("definitive Pro: the Pro control renders and nothing is locked", () => {
    render(<WhyMatchPanel job={job} candidate={candidate} isPro={true} />);
    expect(proCta()).toBeTruthy();
    expect(lockedCta()).toBeNull();
    expect(lockIcon()).toBeNull();
  });
});
