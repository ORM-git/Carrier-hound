// @vitest-environment jsdom
/**
 * Row 230: on a first visit the tour took every click on the filter bar, so the sort control did nothing.
 *
 * jsdom has no layout, so `elementFromPoint` finds nothing there. `elementAt` below stands in for it. The stacking is
 * real: the components, their classes and tokens.css are compiled by Tailwind and read back as computed styles. Fixed
 * boxes come from those styles too. Only the boxes of the bar, its two controls, the sort list, the notice and the
 * card's height are given here. A click goes to whatever is on top at that point, as in a browser.
 */
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import tailwindConfig from "../../../../tailwind.config";
import CookieNotice, { COOKIE_CONSENT_KEY } from "@/components/CookieNotice";
import { isTourDismissed, markTourDismissed } from "@/lib/onboarding/firstJobsExperience";
import JobFilterBar, { type JobFilterValues } from "../JobFilterBar";
import JobsProductTour from "../JobsProductTour";

type Box = { left: number; top: number; right: number; bottom: number };
const HEIGHT = 900;
/** At 1024 the chips wrap to one more line, so the bar is taller and its last control is lower. */
const SCREENS = [
  { width: 1024, bar: { left: 96, top: 56, right: 1000, bottom: 200 }, sort: { left: 860, top: 56, right: 1000, bottom: 88 }, last: { left: 890, top: 168, right: 1000, bottom: 200 } },
  { width: 1440, bar: { left: 272, top: 56, right: 1092, bottom: 128 }, sort: { left: 950, top: 56, right: 1092, bottom: 88 }, last: { left: 982, top: 96, right: 1092, bottom: 128 } },
];
type Screen = (typeof SCREENS)[number];

let screenNow: Screen = SCREENS[1];
let sheet: postcss.Root;
const onChange = vi.fn();
const onOpenAllFilters = vi.fn();
const READER = "reader-1";

const filters: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", sort: "match" };

function Page({ notice, tour }: { notice: boolean; tour: boolean }) {
  const [touring, setTouring] = React.useState(tour);
  const end = () => {
    markTourDismissed(READER);
    setTouring(false);
  };
  return (
    <>
      <aside data-testid="rail" className="fixed left-0 top-0 bottom-0 z-40 w-[72px]" />
      <JobFilterBar
        filters={filters}
        onChange={onChange}
        onClearAll={vi.fn()}
        activeCount={0}
        onOpenAllFilters={onOpenAllFilters}
        onOpenMobileFilters={vi.fn()}
        isMobileFiltersOpen={false}
        mobileFiltersTriggerRef={{ current: null }}
        hasConfirmedResume={false}
      />
      <article data-testid="job">
        <span data-tour="tour-score" />
        <span data-tour="tour-company" />
        <span data-tour="tour-card-facts" />
        <span data-tour="tour-job-details" />
      </article>
      <JobsProductTour isActive={touring} onComplete={end} onExit={end} />
      {notice && <CookieNotice />}
    </>
  );
}

// The phone row comes first in the page and is hidden at these widths, so the last match is the desktop control.
const lastMatch = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector)).at(-1);
const sortButton = () => lastMatch('button[aria-label^="Sort by:"]')!;
const lastControl = () => lastMatch('button[aria-label="Open all filters drawer"]')!;
const option = (name: string) => Array.from(document.querySelectorAll("button")).find((el) => !el.ariaLabel && el.textContent!.startsWith(name)) ?? null;
const clickLayer = () => lastMatch("[data-tour-click-layer]") ?? lastMatch('[aria-label="Guided Product Tour"]')!;
const card = () => lastMatch('[aria-label="Guided Product Tour"] > [role=region]') ?? null;

function modelledBox(el: Element): Box | null {
  const { width, bar, sort, last } = screenNow;
  if (el.matches("[data-testid=job]")) return { left: bar.left, top: 220, right: bar.right, bottom: 520 };
  if (el.matches("[data-tour=tour-score]")) return { left: 300, top: 240, right: 360, bottom: 290 };
  if (el.matches('[data-testid="job"] [data-tour]')) return { left: 380, top: 240, right: 700, bottom: 290 };
  if (el.contains(sortButton()) && el.classList.contains("sticky")) return bar;
  if (el === sortButton()) return sort;
  if (el === lastControl()) return last;
  if (el === option("Top matched")) return { left: sort.right - 200, top: sort.bottom + 12, right: sort.right - 10, bottom: sort.bottom + 48 };
  if (el === option("Most recent")) return { left: sort.right - 200, top: sort.bottom + 52, right: sort.right - 10, bottom: sort.bottom + 88 };
  const style = getComputedStyle(el);
  if (style.position !== "fixed") return null;
  const px = (value: string) => (/^-?[\d.]+(px|rem)$/.test(value) ? parseFloat(value) * (value.endsWith("rem") ? 16 : 1) : value === "0" ? 0 : null);
  const [left, top, right, bottom, w] = [style.left, style.top, style.right, style.bottom, style.width].map(px);
  // The notice and the card have the height of their text.
  const h = el.id === "cm-cookie-notice" && top === null ? 57 : el === card() ? 240 : px(style.height);
  const x = left ?? width - (right ?? 0) - (w ?? 0);
  const y = top ?? HEIGHT - (bottom ?? 0) - (h ?? 0);
  return { left: x, top: y, right: w !== null ? x + w : width - (right ?? 0), bottom: h !== null ? y + h : HEIGHT - (bottom ?? 0) };
}

/** The z-index of each stacking context from the page down to the element, then its place in the page. */
function paintKey(el: Element): number[] {
  const order = Array.from(document.querySelectorAll("*"));
  const key: number[] = [];
  for (let node: Element | null = el; node; node = node.parentElement) {
    const { position, zIndex } = getComputedStyle(node);
    const z = /var\((--[\w-]+)\)/.test(zIndex) ? getComputedStyle(document.documentElement).getPropertyValue(RegExp.$1).trim() : zIndex;
    if (position !== "static" && position !== "" && z !== "" && z !== "auto") key.unshift(Number(z), order.indexOf(node));
  }
  return [...key, 0, order.indexOf(el)];
}

const above = (a: Element, b: Element) => {
  const [ka, kb] = [paintKey(a), paintKey(b)];
  const at = ka.findIndex((n, i) => n !== kb[i]);
  return at !== -1 && ka[at] > (kb[at] ?? -1);
};

function elementAt(x: number, y: number): Element {
  const hits = Array.from(document.body.querySelectorAll("*")).filter((el) => {
    const box = modelledBox(el);
    return box !== null && x >= box.left && x < box.right && y >= box.top && y < box.bottom && getComputedStyle(el).pointerEvents !== "none";
  });
  return hits.reduce((top, el) => (above(el, top) ? el : top), document.body as Element);
}

function clickOn(el: Element) {
  const box = modelledBox(el)!;
  const target = elementAt((box.left + box.right) / 2, (box.top + box.bottom) / 2);
  fireEvent.mouseDown(target);
  fireEvent.click(target);
  return target;
}

async function open(at: Screen, shown: { notice: boolean; tour: boolean }) {
  screenNow = at;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: at.width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: HEIGHT });
  const css = sheet.clone();
  css.walkAtRules("media", (rule) => {
    const min = /^\(min-width: (\d+)px\)$/.exec(rule.params);
    if (min && Number(min[1]) <= at.width) rule.replaceWith(rule.nodes ?? []);
    else rule.remove();
  });
  const style = document.createElement("style");
  style.textContent = css.toString();
  document.head.appendChild(style);
  onTestFinished(() => style.remove());
  const page = render(<Page {...shown} />);
  await act(async () => {});
  expect(document.getElementById("cm-cookie-notice") !== null, "the notice").toBe(shown.notice);
  expect(card() !== null, "the tour").toBe(shown.tour);
  return page;
}

async function sortWorks() {
  expect(option("Most recent")).toBeNull();
  expect(clickOn(sortButton())).toBe(sortButton());
  expect(clickOn(option("Most recent")!).textContent).toContain("Most recent");
  expect(onChange).toHaveBeenCalledWith({ sort: "newest" });
}

beforeAll(async () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
  const files = ["src/components/jobs/JobFilterBar.tsx", "src/components/jobs/JobsProductTour.tsx", "src/components/CookieNotice.tsx"];
  const config = { ...tailwindConfig, content: [...files.map((path) => ({ raw: read(path), extension: "tsx" })), { raw: "z-40 w-[72px] top-0 left-0", extension: "html" }], corePlugins: { preflight: false } };
  sheet = (await postcss([tailwindcss(config as never)]).process(`${read("src/styles/tokens.css")}\n@tailwind utilities;`, { from: undefined })).root as postcss.Root;
});

beforeEach(() => {
  localStorage.clear();
  onChange.mockClear();
  onOpenAllFilters.mockClear();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = modelledBox(this) ?? { left: 0, top: 0, right: 0, bottom: 0 };
    return { ...box, x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top, toJSON: () => ({}) } as DOMRect;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the sort control on a first visit", () => {
  it("opens and sorts with the notice up and the tour on its first step", async () => {
    await open(SCREENS[1], { notice: true, tour: true });
    expect(card()!.textContent).toContain("1 of 5");
    await sortWorks();
  });

  it("opens and sorts with only the notice up", async () => {
    await open(SCREENS[1], { notice: true, tour: false });
    await sortWorks();
  });

  it("opens and sorts with only the tour up", async () => {
    await open(SCREENS[1], { notice: false, tour: true });
    await sortWorks();
  });

  it.each(SCREENS)("has the whole bar clear at $width", async (at) => {
    await open(at, { notice: true, tour: true });
    expect(clickOn(lastControl())).toBe(lastControl());
    expect(onOpenAllFilters).toHaveBeenCalledTimes(1);
    await sortWorks();
  });
});

describe("nothing else moves", () => {
  it("shows the notice once and records its dismissal", async () => {
    const first = await open(SCREENS[1], { notice: true, tour: true });
    clickOnNoticeButton();
    expect(document.getElementById("cm-cookie-notice")).toBeNull();
    expect(COOKIE_CONSENT_KEY).toBe("cm_cookie_notice");
    expect(JSON.parse(localStorage.getItem("cm_cookie_notice")!)).toMatchObject({ v: 1 });
    first.unmount();
    render(<CookieNotice />);
    expect(document.getElementById("cm-cookie-notice")).toBeNull();
  });

  it("runs the five steps, marks the tour done, and puts the bar back", async () => {
    await open(SCREENS[1], { notice: true, tour: true });
    const seen: string[] = [];
    for (let step = 0; step < 5; step += 1) {
      seen.push(card()!.querySelector("h3")!.textContent!);
      expect(isTourDismissed(READER)).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: step === 4 ? "Done" : "Next" }));
    }
    expect(seen).toEqual(["Your compatibility score", "Adjust Your Job Preferences", "Company and role", "Job details on the card", "Pro opens the full listing"]);
    expect(card()).toBeNull();
    expect(isTourDismissed(READER)).toBe(true);
    expect(Object.keys(localStorage).some((key) => key.startsWith(`cm_jobs_tour_dismissed_${READER}`))).toBe(true);
    expect(getComputedStyle(document.documentElement).getPropertyValue("--cm-z-sticky").trim()).toBe("30");
  });

  it("still takes the clicks on the rest of the page, and leaves the top bar free", async () => {
    await open(SCREENS[1], { notice: true, tour: true });
    expect(clickOn(screen.getByTestId("rail"))).toBe(clickLayer());
    expect(elementAt(800, 400)).toBe(clickLayer());
    expect(elementAt(800, 30)).toBe(document.body);
  });

  it("keeps the dim, the ring and the card drawn over the bar", async () => {
    await open(SCREENS[1], { notice: true, tour: true });
    const bar = sortButton().closest(".sticky")!;
    expect(above(document.querySelector("[data-tour-spotlight]")!, bar)).toBe(true);
    expect(above(card()!, bar)).toBe(true);
    expect(elementAt(card()!.getBoundingClientRect().left + 20, card()!.getBoundingClientRect().top + 20)).toBe(card());
  });

  it("keeps the bar's controls, their order and their labels", async () => {
    await open(SCREENS[1], { notice: true, tour: true });
    const names = Array.from(document.querySelectorAll(".job-filter-bar-container button")).map((el) => el.getAttribute("aria-label") ?? el.textContent);
    expect(names).toEqual([
      "Location filter: All", "Job category filter: All", "Level filter: All", "Job type filter: All", "Sort by: Recommended",
      // row 205 supersedes the earlier no-label-change rule on this card; `all` was a raw-value fallback, not a label.
      "Work model filter: All", "Date posted filter: Any time", "Experience filter: All", "Min Salary filter: All", "Source filter: All",
      "Company filter: All", "Open all filters drawer",
    ]);
  });
});

function clickOnNoticeButton() {
  // The button has no box of its own here, so this checks that the notice is on top where the button is.
  const box = modelledBox(document.getElementById("cm-cookie-notice")!)!;
  expect(elementAt(box.right - 200, box.top + 20).id).toBe("cm-cookie-notice");
  fireEvent.click(screen.getByRole("button", { name: "Accept essential cookies and close notice" }));
}
