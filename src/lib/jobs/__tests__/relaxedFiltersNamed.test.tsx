// @vitest-environment jsdom
/**
 * Row: "Feed loosens filters one at a time, each row naming what it gave up."
 *
 * The server has always named what it gave up: `route.ts:5684` emits `relaxed: { rungs, labels }` with reader-facing
 * labels, and `getLiveJobs` dropped the field, so the bar kept rendering filters the page had not applied and nothing in
 * src/app or src/components ever saw a label. These cells pin the two halves of the client repair: the answer carries
 * the labels through, and the line says them.
 */
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import FeedDegradedNotice, { relaxedLabelsLine } from "@/components/jobs/FeedDegradedNotice";
import { mergeRelaxedLabels } from "../relaxedRow";
import { getLiveJobs, relaxedFromBody } from "../service";
import { vi } from "vitest";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

afterEach(() => cleanup());

describe("the line a relaxed page owes the reader", () => {
  it("(a) it names every label the server sent, not only the first", () => {
    // More than one rung, because a one-label fixture cannot show that the list is joined rather than truncated.
    render(<FeedDegradedNotice reason={null} relaxedLabels={["Job type", "Seniority"]} />);
    const line = screen.getByTestId("feed-relaxed").textContent ?? "";
    expect(line).toBe(
      "To show you more results, this list also includes jobs that do not match these filters: Job type, Seniority. Your other filters still apply."
    );
  });

  it("(b) a page that relaxed nothing says nothing", () => {
    render(<FeedDegradedNotice reason={null} relaxedLabels={[]} />);
    expect(screen.queryByTestId("feed-relaxed")).toBeNull();
  });

  it("(c) the relaxed line and the reason line are different facts and both render", () => {
    // A page can be both relaxed and a fallback. A reader told only about the fallback still would not know which of
    // their own filters the list stopped applying.
    render(<FeedDegradedNotice reason="deadline-fallback" relaxedLabels={["Place"]} />);
    expect(screen.getByTestId("feed-relaxed")).toBeTruthy();
    expect(screen.getByTestId("feed-degraded-deadline")).toBeTruthy();
  });

  it("(c2) a relaxed answer served newest-first renders both lines", () => {
    // The combination that would drop the relaxed line silently (29 Dec 2026, re-cut on #4147): the recency branch
    // returns early, so if the relaxed line lived inside the reason line it would vanish exactly when the answer was
    // both relaxed and served newest-first. It lives in the wrapper, above the reason line, and this pins that.
    render(<FeedDegradedNotice reason={null} recencyOrder relaxedLabels={["Job type"]} />);
    expect(screen.getByTestId("feed-relaxed").textContent).toContain("Job type");
    expect(screen.getByTestId("feed-degraded-recency").textContent).toContain(
      "This list shows the newest jobs rather than your ranked matches."
    );
  });

  it("(d) the sentence is one sentence for any number of labels", () => {
    // No "filter" versus "filters" decision in code: the colon carries it.
    expect(relaxedLabelsLine(["Place"])).toContain("these filters: Place.");
    expect(relaxedLabelsLine(["Place", "Job type", "Seniority"])).toContain("these filters: Place, Job type, Seniority.");
  });
});

describe("a list names every filter it gave up, not only the first page's (row 356)", () => {
  it("adds what a later page gave up, once, in the order it was given up", () => {
    const afterTwo = mergeRelaxedLabels(["Job type"], ["Level"]);
    expect(mergeRelaxedLabels(afterTwo, ["Category", "Level"])).toEqual(["Job type", "Level", "Category"]);
  });

  it("hands back the same list when a page gave up nothing new", () => {
    const named = ["Job type"];
    expect(mergeRelaxedLabels(named, ["Job type"])).toBe(named);
    expect(mergeRelaxedLabels(named, [])).toBe(named);
  });

  it("a healthy relaxed page names the filters and does not also claim that search is slow", () => {
    render(<FeedDegradedNotice reason={null} relaxedLabels={["Job type", "Level", "Category"]} servedCount={6} pageSize={25} />);
    expect(screen.getByTestId("feed-relaxed").textContent).toContain("Job type, Level, Category");
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
  });
});

describe("the answer carries the labels, and cannot arrive with rungs and no words", () => {
  it("(e) a body naming two rungs reaches the client with both, in the server's own words", () => {
    const relaxed = relaxedFromBody({ rungs: ["job_type", "seniority"], labels: ["Job type", "Seniority"] });
    expect(relaxed).toEqual({ rungs: ["job_type", "seniority"], labels: ["Job type", "Seniority"] });
  });

  it("(f) rungs with no labels are named here rather than rendering an empty list after a colon", () => {
    // A silent mix wearing the shape of a disclosure: the sentence would read "these filters: ." and the reader would be
    // told nothing while the page looked like it had told them. The words come from the same function the server uses.
    const relaxed = relaxedFromBody({ rungs: ["job_type"] });
    expect(relaxed?.labels.length).toBeGreaterThan(0);
    expect(relaxed?.labels[0]).toBeTruthy();
  });

  it("(g) nothing relaxed is nothing to say", () => {
    expect(relaxedFromBody(null)).toBeNull();
    expect(relaxedFromBody({})).toBeNull();
    expect(relaxedFromBody({ rungs: [], labels: [] })).toBeNull();
  });
});

describe("the mapping site, not just the helper", () => {
  it("(h) a 200 answer carrying relaxed reaches the caller with its labels", async () => {
    // The helper is exercised above; this is the line that puts it in the result, and without this cell deleting that
    // line would leave every other cell green - which is how the field was dropped for as long as it was.
    const row = {
      id: "00000000-0000-4000-8000-000000000001",
      title: "Backend Engineer",
      company: "Acme",
      location: "Bengaluru, India",
      country_code: "IN",
      job_type: "full-time",
      posted_at: new Date().toISOString(),
      is_active: true,
      status: "active",
      verified: true,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            jobs: [row],
            totalCount: 1,
            hasNextPage: false,
            nextCursor: null,
            relaxed: { rungs: ["job_type", "seniority"], labels: ["Job type", "Seniority"] },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );
    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });
    expect(res.relaxed?.labels).toEqual(["Job type", "Seniority"]);
    vi.unstubAllGlobals();
  });
});
