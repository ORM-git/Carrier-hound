// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import JobCardContent from "../JobCardContent";

afterEach(cleanup);

const job = {
  id: "req-1",
  title: "Senior Backend Engineer",
  company: "Bosch Group",
  location: "Bengaluru, IN",
  country: "IN",
  type: "Full-time",
  salary: "",
  remoteScope: "onsite",
} as any;

const noop = () => {};
const baseProps = {
  index: 0,
  isPro: true,
  isSaved: false,
  matchScore: null,
  cardZeroSkills: false,
  isRecent: false,
  postedRelative: null,
  companyPills: [],
  getTagColorClass: () => "",
  formatRelativeTime: () => "",
  handleHideJob: noop,
  handleToggleApplied: noop,
  handleSaveJob: noop,
  handleSelectJob: noop,
  handleLockedAction: noop,
};

const rows = [
  { id: "req-1", location: "Bengaluru, IN", applyUrl: "https://example.test/apply/1" },
  { id: "req-2", location: "Hyderabad, IN", applyUrl: "https://example.test/apply/2" },
  { id: "req-3", location: "Remote", applyUrl: "https://example.test/apply/3" },
];

describe("a card that stands for several open requisitions", () => {
  it("says nothing when it stands for one", () => {
    const { queryByTestId } = render(<JobCardContent job={job} {...baseProps} />);
    expect(queryByTestId("openings-toggle")).toBeNull();
    expect(queryByTestId("openings-list")).toBeNull();
  });

  it("prints the count in plain type beside the location", () => {
    const { getByTestId } = render(
      <JobCardContent
        job={job}
        {...baseProps}
        openings={{ count: 3, locations: ["Bengaluru, IN", "Hyderabad, IN", "Remote"] }}
        openingsRows={rows}
      />,
    );
    const toggle = getByTestId("openings-toggle");
    expect(toggle.textContent).toContain("3 openings");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("carries the group's deduped locations in the card's own location slot", () => {
    const { getByTestId } = render(
      <JobCardContent
        job={job}
        {...baseProps}
        openings={{ count: 3, locations: ["Bengaluru, IN", "Hyderabad, IN", "Remote"] }}
        openingsRows={rows}
      />,
    );
    const more = getByTestId("card-location-more");
    expect(more.textContent).toContain("+2");
    expect(more.closest("div")?.getAttribute("title")).toBe("Bengaluru, IN · Hyderabad, IN · Remote");
  });

  it("opens a list in which every requisition in the group is reachable with its own apply link", () => {
    const { getByTestId, queryByTestId } = render(
      <JobCardContent
        job={job}
        {...baseProps}
        openings={{ count: 3, locations: ["Bengaluru, IN", "Hyderabad, IN", "Remote"] }}
        openingsRows={rows}
      />,
    );
    expect(queryByTestId("openings-list")).toBeNull();
    fireEvent.click(getByTestId("openings-toggle"));
    const list = getByTestId("openings-list");
    // The phone branch renders its own copy of the same list; both are in the DOM, one is CSS-hidden.
    // The phone chip never spells the word out: the location keeps the width and the count is the bare
    // number, with the full wording in its tooltip and aria-label.
    const mobileToggle = getByTestId("openings-toggle-mobile");
    expect(mobileToggle.textContent?.trim()).toBe("3");
    expect(mobileToggle.getAttribute("title")).toBe("3 openings");
    const mobileList = getByTestId("openings-list-mobile");
    expect(mobileList.querySelectorAll("[data-requisition-id]").length).toBe(rows.length);
    const seen = Array.from(list.querySelectorAll("[data-requisition-id]")).map((el) => el.getAttribute("data-requisition-id"));
    expect(seen.sort()).toEqual(rows.map((r) => r.id).sort());
    for (const row of rows) {
      const item = list.querySelector(`[data-requisition-id="${row.id}"]`);
      expect(item).not.toBeNull();
      expect(item!.querySelector("a")?.getAttribute("href")).toBe(row.applyUrl);
    }
  });
});
