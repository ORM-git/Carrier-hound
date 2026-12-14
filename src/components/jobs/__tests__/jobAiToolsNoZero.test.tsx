// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import JobAiToolsPanel from "../JobAiToolsPanel";
import type { LiveJob } from "@/lib/jobs/service";
import { MATCH_TIER_SENTENCE_LABEL } from "@/lib/jobs/matchLabel";

vi.mock("next/link", () => ({ default: ({ children, ...props }: any) => <a {...props}>{children}</a> }));

afterEach(cleanup);

const job: LiveJob = {
  id: "ai-1", title: "Senior Data Analyst", company: "Fixture", location: "Remote", date: "", postedAt: "",
  salary: "", category: "data", remote: true, country: "GB", type: "Full-time", directSource: true,
  applyUrl: "https://example.com/apply", skills: ["SQL"], description: "SQL and dashboards.",
};

const noop = () => {};

/**
 * Owner, 13 Dec: the same rule on the detail's AI panel - a computed 0 prints no percentage and no verdict. The panel's
 * own label came from matchTier, which maps 0 to "fair", so it could read "0% Match / Fair match".
 */
describe("the AI tools panel prints no percentage and no verdict for a computed zero", () => {
  const show = (matchScore: number | null) =>
    render(
      <JobAiToolsPanel
        job={{ ...job, matchScore } as LiveJob}
        candidate={null}
        user={null}
        isPro
        diagnostics={null}
        isSaved={false}
        onSave={noop}
      />,
    );

  it("a score of exactly 0 shows neither the number nor a verdict", () => {
    const { container } = show(0);
    const text = container.textContent || "";
    expect(text).not.toMatch(/(?<![0-9])0\s*%/);
    for (const verdict of Object.values(MATCH_TIER_SENTENCE_LABEL)) expect(text).not.toContain(verdict);
  });

  it("a computed positive score still shows its number", () => {
    // The panel's verdict line only renders with a confirmed resume and diagnostics, so the number is what this
    // surface proves here; the verdict-with-a-score rule is covered on the card and the detail.
    const { container } = show(74);
    expect(container.textContent || "").toMatch(/74\s*%/);
  });
});
