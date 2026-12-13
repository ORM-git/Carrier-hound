// @vitest-environment jsdom
/**
 * Pins the salary chip's currency mapping, one row per case, so a failure names the value that broke.
 *
 * Owner, 13 Dec: the chip drew a dollar sign in front of every amount, so a rupee salary read "$ ₹40L – ₹60L".
 * The old guard only asked that "one of five currency icons is present", which passes with the dollar sign back
 * on a rupee value - the exact bug. Each row here asserts the icon that must be drawn AND that the other four are
 * not, so no substitution can slip through.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import JobCardContent from "@/components/jobs/JobCardContent";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

const ICONS = {
  rupee: "lucide-indian-rupee",
  dollar: "lucide-dollar-sign",
  euro: "lucide-euro",
  pound: "lucide-pound-sterling",
  coins: "lucide-coins",
} as const;

type IconName = keyof typeof ICONS;

const base = {
  id: "currency-1",
  title: "Senior Software Engineer",
  company: "Razorpay",
  location: "Bengaluru, India",
  remote: false,
  remoteScope: "hybrid",
  salary: "",
  category: "engineering",
  country: "IN",
  type: "Full-time",
  description: "",
  skills: [],
  applyUrl: "https://example.test/jobs/1",
  date: "",
  directSource: true,
} as unknown as LiveJob;

/** Which of the five salary icons the rendered card draws. */
function drawnIcons(salary: string): Record<IconName, boolean> {
  const job = { ...base, salary, salary_display: salary, salary_original: salary } as unknown as LiveJob;
  const { container } = render(
    <JobCardContent
      job={job}
      index={0}
      isPro
      isSaved={false}
      matchScore={null}
      cardZeroSkills={false}
      isRecent={false}
      postedRelative={null}
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={() => ""}
      handleHideJob={() => {}}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
    />,
  );
  const out = {} as Record<IconName, boolean>;
  for (const [name, cls] of Object.entries(ICONS) as Array<[IconName, string]>) {
    out[name] = container.querySelector(`.${cls}`) !== null;
  }
  return out;
}

afterEach(cleanup);

const CASES: Array<[string, IconName | "none"]> = [
  // A value that already carries its own symbol draws no icon: drawing one duplicates it.
  ["₹40L – ₹60L", "none"],
  ["$120,000", "none"],
  ["€80,000", "none"],
  ["£80,000", "none"],
  ["¥900万", "none"],
  // A currency code names the currency the amount does not, so the matching symbol is drawn.
  ["INR 40L – 60L", "rupee"],
  ["Rs 40L", "rupee"],
  ["Rs. 40L", "rupee"],
  ["inr 40l", "rupee"],
  ["USD 120,000", "dollar"],
  ["usd 120,000", "dollar"],
  ["EUR 80,000", "euro"],
  ["eur 80,000", "euro"],
  ["GBP 80,000", "pound"],
  ["gbp 80,000", "pound"],
  // A currency this chip does not map, and a word, get the neutral coin rather than a guessed symbol.
  ["CAD 120,000", "coins"],
  ["Competitive", "coins"],
];

describe("salary chip currency icon", () => {
  for (const [salary, expected] of CASES) {
    it(`${JSON.stringify(salary)} -> ${expected}`, () => {
      const drawn = drawnIcons(salary);
      if (expected === "none") {
        expect(Object.entries(drawn).filter(([, v]) => v).map(([k]) => k)).toEqual([]);
        return;
      }
      expect(drawn[expected]).toBe(true);
      for (const other of Object.keys(ICONS) as IconName[]) {
        if (other !== expected) expect(drawn[other]).toBe(false);
      }
    });
  }

  it("an unlisted salary draws no icon at all", () => {
    const drawn = drawnIcons("");
    expect(Object.values(drawn).some(Boolean)).toBe(false);
  });
});
