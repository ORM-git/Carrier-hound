// @vitest-environment jsdom
// Row 256: the Job description block had one sentence for two different states - a Pro row whose posting stores no
// body, and a non-Pro row whose description the server never sends. The sentence ("Open the linked posting ...") is
// true of neither: it reads as a route, and it carries no link. A Pro reader now meets a plain statement plus the
// outbound link; a non-Pro reader meets the plan, named.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => <div aria-hidden="true" /> }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

import JobDetailView from "@/components/jobs/JobDetailView";

const base: LiveJob = {
  id: "job-desc-1", title: "Warehouse Operative", company: "Fixture Logistics", location: "Leeds, UK", date: "",
  postedAt: "", salary: "", category: "operations", remote: false, country: "GB", type: "Full-time",
  directSource: true, applyUrl: "https://boards.greenhouse.io/fixture/jobs/9", skills: [], description: "",
};

function show(props: { job?: LiveJob; isPro?: boolean }) {
  return render(
    <JobDetailView
      job={props.job ?? base}
      candidate={null}
      user={null}
      isPro={props.isPro ?? true}
      isSaved={false}
      onSave={() => {}}
      onApply={() => {}}
      onBack={() => {}}
    />,
  );
}

const OLD_POINTER = /Open the linked posting to view the complete job details and application instructions/;

afterEach(() => cleanup());

describe("Job description block states", () => {
  it("a Pro row with no stored body says so plainly and links the posting", () => {
    show({ isPro: true });
    expect(screen.getByTestId("detail-description-absent").textContent).toContain(
      "This posting didn't include a description.",
    );
    const link = screen.getByRole("link", { name: "the linked posting" });
    expect(link.getAttribute("href")).toBe("https://boards.greenhouse.io/fixture/jobs/9");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(document.body.textContent).not.toMatch(OLD_POINTER);
  });

  // Row 334: the server now says what its own read came to, and the two absences are not the same fact.
  it("a row whose read failed says the read failed, not that the posting has no description", () => {
    show({ isPro: true, job: { ...base, descriptionState: "unavailable" } });
    const block = screen.getByTestId("detail-description-unavailable");
    expect(block.textContent).toContain("We couldn't load this posting's description just now.");
    expect(block.textContent).not.toContain("This posting didn't include a description.");
    expect(screen.getByRole("link", { name: "the linked posting" })).toBeTruthy();
  });

  it("a row the server read and found empty says nothing is stored, and claims nothing about the source", () => {
    show({ isPro: true, job: { ...base, descriptionState: "empty" } });
    const block = screen.getByTestId("detail-description-absent");
    expect(block.textContent).toContain("No description is stored for this posting.");
    expect(block.textContent).not.toContain("This posting didn't include a description.");
  });

  it("a Pro row with no body and no outbound URL still states the fact and draws no link", () => {
    show({ isPro: true, job: { ...base, applyUrl: "" } });
    expect(screen.getByTestId("detail-description-absent").textContent).toContain(
      "This posting didn't include a description.",
    );
    expect(screen.queryByRole("link", { name: "the linked posting" })).toBeNull();
  });

  it("a Pro row that carries a body renders the body, not the absent statement", () => {
    show({ isPro: true, job: { ...base, description: "Load trailers, scan freight, keep the floor clear." } });
    expect(screen.queryByTestId("detail-description-absent")).toBeNull();
    expect(document.body.textContent).toContain("Load trailers, scan freight, keep the floor clear.");
  });

  it("a non-Pro row names the plan instead of describing the posting as if its text lived elsewhere", () => {
    show({ isPro: false });
    expect(screen.getByTestId("detail-description-plan").textContent).toBe("Job descriptions are part of Pro.");
    expect(screen.queryByTestId("detail-description-absent")).toBeNull();
    expect(document.body.textContent).not.toMatch(OLD_POINTER);
  });
});
