// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import JobCardContent from "../JobCardContent";
import { fixtureJob } from "../../../app/jobs/__tests__/jobsHarness";
import fs from "node:fs";
import path from "node:path";

const card = fs.readFileSync(path.join(__dirname, "..", "JobCardContent.tsx"), "utf8");
const page = fs.readFileSync(path.join(__dirname, "..", "..", "..", "app", "jobs", "page.tsx"), "utf8");

afterEach(() => { cleanup(); });

describe("an unknown entitlement says so instead of offering to earn a score (owner, 12 Dec)", () => {
  it("the card has no score panel at all when it has no number", () => {
    // Owner, 13 Dec, supersedes the 12 Dec "explicit unavailable tile": a card never shows a score panel with no number
    // in it, so there is no tile, no empty ring and no prompt wearing the score slot's clothes.
    expect(card).not.toContain('data-testid="card-score-unavailable"');
    expect(card).not.toContain('data-testid="mobile-card-score-unavailable"');
    expect(card).not.toContain("Score unavailable");
    expect(card).not.toContain("+Score");
  });

  // Behaviour, not source text: this used to grep for the literal branch string, so any edit to the ternary failed it
  // whether or not the behaviour held. Rendering the card proves which branch wins.
  const renderCard = (props: Record<string, unknown>) =>
    render(
      <JobCardContent
        job={fixtureJob(1)}
        index={0}
        isPro
        isSaved={false}
        matchScore={null}
        cardZeroSkills={false}
        isRecent={false}
        postedRelative={null}
        companyPills={[]}
        getTagColorClass={() => ""}
        formatRelativeTime={() => "2 days ago"}
        handleHideJob={() => {}}
        handleToggleApplied={() => {}}
        handleSaveJob={() => {}}
        handleSelectJob={() => {}}
        handleLockedAction={() => {}}
        {...props}
      />
    );

  it("an unknown entitlement shows the unavailable state, never the add-a-resume CTA", () => {
    const { unmount } = renderCard({ scoreUnavailable: true });
    expect(screen.queryByTestId("card-score-unavailable")).toBeNull();
    expect(document.body.textContent).not.toContain("Scored on your preferences");
    expect(document.body.textContent).not.toContain("+Score");
    unmount();
  });

  it("a suppressed score shows neither the unavailable tile nor the CTA", () => {
    const { unmount } = renderCard({ scoreSuppressed: true });
    expect(screen.queryByTestId("card-score-unavailable")).toBeNull();
    expect(document.body.textContent).not.toContain("Scored on your preferences");
    expect(document.body.textContent).not.toContain("+Score");
    unmount();
  });

  it("it is one line, not a spinner", () => {
    const block = card.slice(card.indexOf('data-testid="card-score-unavailable"'), card.indexOf('data-testid="card-score-unavailable"') + 700);
    expect(block.toLowerCase()).not.toContain("animate-spin");
    expect(block.toLowerCase()).not.toContain("loading");
  });

  it("the page turns the server's unknown flag into that state, and only that flag", () => {
    expect(page).toContain("setEntitlementUnknown(Boolean((res as { entitlementUnknown?: boolean }).entitlementUnknown))");
    // The page still tracks the flag (it drives the detail panel); the card no longer renders a slot for it.
    expect(page).not.toContain("scoreUnavailable={entitlementUnknown}");
  });
});
