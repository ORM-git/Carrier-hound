// @vitest-environment jsdom
import { readFileSync } from "fs";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "#"} {...p}>{children}</a>,
}));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div data-testid="company-logo" /> }));

import JobCardContent from "@/components/jobs/JobCardContent";

// CM mobile item 19: the mobile card score is a 56px CM-blue ring (J01 weight) from the same matchScore; no invented score.
const page = readFileSync("src/app/jobs/page.tsx", "utf8");
const card = readFileSync("src/components/jobs/JobCardContent.tsx", "utf8");
const ring = card.slice(card.indexOf("function CircularMatchRing("));

// The card's own salary gate: `salaryVisible ?? isPro`, and a masked row stays masked even when visible.
const job: any = {
  id: "card-1",
  title: "Analyst",
  company: "Co",
  location: "Remote",
  salary: "$120k",
  category: "engineering",
  remote: true,
  remoteScope: "worldwide",
  country: "US",
  type: "full-time",
  postedAt: new Date().toISOString(),
  skills: [],
};

function renderCard(salaryVisible: boolean) {
  return render(
    <JobCardContent
      job={job}
      index={0}
      isPro={salaryVisible}
      salaryVisible={salaryVisible}
      locationVisible={salaryVisible}
      isSaved={false}
      matchScore={82}
      cardZeroSkills={false}
      isRecent
      postedRelative="1d ago"
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={() => "1d ago"}
      handleHideJob={() => {}}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
    />
  );
}

afterEach(cleanup);

describe("mobile card score weight (item 19)", () => {
  it("Jobs page adopts the shared renderer with the computed real score", () => {
    expect(page).toContain('import JobCardContent from "@/components/jobs/JobCardContent"');
    const adoption = page.match(/<JobCardContent\b[\s\S]*?\/>/)?.[0];
    expect(adoption).toBeDefined();
    // Data props only. Entitlement is asserted by mounting the card below: a source grep for the prop name
    // broke the moment the page started passing a derived value, and it never tested the behaviour anyway.
    for (const prop of ["job", "matchScore", "cardZeroSkills"]) expect(adoption).toContain(`${prop}={${prop}}`);
    for (const previewOnly of ["scoreDescription=", "footerActions=", "footerText="]) expect(adoption).not.toContain(previewOnly);
    expect(card).toContain('export default function JobCardContent(');
    expect(card).toContain('<CircularMatchRing');
  });

  it("the card shows the salary when the plan can see it and masks it when it cannot", () => {
    renderCard(true);
    expect(screen.queryAllByLabelText("Salary locked").length).toBe(0);
    expect(screen.getAllByText("$120k").length).toBeGreaterThan(0);

    cleanup();
    renderCard(false);
    expect(screen.getAllByLabelText("Salary locked").length).toBeGreaterThan(0);
    expect(screen.queryByText("$120k")).toBeNull();
  });

  it("renders the real matchScore in a 56px light ring with an accessible label", () => {
    // Owner, 14 Dec: the guard around this block is now scoreIsComputed rather than two inline literals, which moved
    // the lines the slice has to cover. The slice is widened rather than the assertion loosened: what is pinned is
    // still that this block holds its own cardScore and draws the ring from it.
    const block = card.slice(card.indexOf('data-testid="mobile-card-score"') - 1600, card.indexOf('data-testid="mobile-card-score"') + 900);
    expect(block).toContain("const cardScore = matchScore;");
    expect(block).toContain("aria-label={scoreDescription || `Fit Match: ${cardScore}%`}");
    expect(block).toContain("<CircularMatchRing score={cardScore} size={56} strokeWidth={2.4} light />");
    expect(card).not.toContain("w-[54px] h-[30px]");
  });

  it("the capsule is a solid arc on a pale track with a bold percent; the resume link is gone (owner, 13 Dec)", () => {
    // Every arc uses the Apply-button lime #d8ff49 (owner, 5 Dec), mobile capsule included.
    expect(ring).not.toContain('linearGradient id');
    expect(ring).not.toContain('{gradient && (');
    expect(ring.split('stroke="#d8ff49"').length - 1).toBe(2);
    expect(ring).toContain('stroke={light ? "#E2E8F0" : "#1E293B"}');
    expect(ring).toContain('text-[0.62em]');
    expect(ring).toContain('font-extrabold');
    expect(ring).toContain('const offset = 100 - displayScore;');
    expect(ring).toContain('pathLength={100}');
    expect(ring).toContain('d={outline}');
    expect(ring).toContain('58 / 104');
    expect(ring).not.toContain('<ellipse');
    // The arc starts where the bottom edge meets the right end and runs clockwise (reference).
    expect(ring).toContain('M ${right} ${height - inset} H ${left}');
    expect(ring).toContain('displayScore > 0 &&');
    expect(card).not.toContain("+Score"); // owner, 13 Dec: the pill is gone
  });

  it("Early applicant tags carry the blue glow on desktop and mobile", () => {
    const glow = "shadow-[0_0_0_1px_rgba(37,99,235,0.18),0_1px_9px_rgba(37,99,235,0.42)]";
    expect(card.split(glow).length - 1).toBe(2);
  });

  it("desktop (laptop-only) match panel: full circle with a real-score lime arc; mobile capsule untouched", () => {
    const panel = card.slice(card.indexOf("Desktop Match Panel"), card.indexOf("PREVIEW SCORE"));
    expect(panel).toContain("<CircularMatchRing");
    expect(panel).toContain('shape="circle"');
    expect(panel).not.toMatch(/^\s*gradient\s*$/m);
    expect(panel).toContain("score={cardScore}");
    expect(panel).not.toContain("emerald");
    expect(panel).not.toContain("hidden md:block");
    expect(card).toContain("<CircularMatchRing score={cardScore} size={56} strokeWidth={2.4} light />");
  });
});
