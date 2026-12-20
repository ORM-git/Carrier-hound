// @vitest-environment jsdom
// Row 101, live 20 Dec: the laptop card prints "+N more" when a job lists several places; the phone card printed
// only the first place, so a multi-city row read as a foreign job inside a city-filtered feed. These cells pin the
// marker on the phone card, its count against the full list, and its absence on a single-place row.
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import JobCardContent from "../JobCardContent";

afterEach(cleanup);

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

function job(location: string) {
  return {
    id: "req-1",
    title: "Field Engineer",
    company: "Intangles",
    location,
    country: "IN",
    type: "Full-time",
    salary: "",
    remoteScope: "onsite",
  } as any;
}

const TWELVE = [
  "Bengaluru, India",
  "Gandhidham, India",
  "Hisar, India",
  "Jamshedpur, India",
  "Kolkata, India",
  "Odisha, India",
  "Raipur, India",
  "Surat, India",
  "Vapi, India",
  "Ahmedabad, India",
  "Jaipur, India",
  "Indore, India",
].join("; ");

describe("the phone card names the places it is not showing", () => {
  it("shows the marker with the number of places left out", () => {
    const { getByTestId } = render(<JobCardContent job={job(TWELVE)} {...baseProps} />);
    const marker = getByTestId("card-location-more-mobile");
    // Twelve places listed, one printed: eleven more.
    expect(marker.textContent).toBe("+11 more");
  });

  it("counts from the row's own list, not a fixed number", () => {
    const { getByTestId } = render(<JobCardContent job={job("Pune, India; Nashik, India; Nagpur, India")} {...baseProps} />);
    expect(getByTestId("card-location-more-mobile").textContent).toBe("+2 more");
  });

  it("shows nothing on a row that names one place", () => {
    const { queryByTestId } = render(<JobCardContent job={job("Kolkata, West Bengal, India")} {...baseProps} />);
    expect(queryByTestId("card-location-more-mobile")).toBeNull();
  });

  it("keeps the full list on the chip, so the marker is not the only way to read it", () => {
    const { getByTestId } = render(<JobCardContent job={job(TWELVE)} {...baseProps} />);
    const chip = getByTestId("mobile-card-facts").querySelector("span[title]");
    expect(chip?.getAttribute("title")).toBe(TWELVE);
  });
});
