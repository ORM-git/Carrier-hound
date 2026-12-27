/**
 * Every desktop filter pill lays out at every desktop width (26 Dec 2026).
 *
 * The owner's walk: at a 1024px window Experience, Min Salary, Source and Company had no layout box (offsetParent null),
 * and at 1280 Source and Company had none - container-query rules in globals.css hid an inactive pill under a container
 * width, with no overflow control. jsdom does not evaluate container queries and this harness has no browser, so the
 * cell evaluates the stylesheet itself: for a container width, it collects every `@container (max-width: Npx)` rule
 * that applies and asks whether any of them hides an inactive pill. That is the CSS the browser would apply, read the
 * way the browser reads it; it is not a measured layout box.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import postcss from "postcss";

const css = fs.readFileSync(path.resolve(__dirname, "../globals.css"), "utf8");
const root = postcss.parse(css);

/** The pills an applying container rule hides (display: none) while they are inactive, at a container width. */
function hiddenPillsAt(width: number): string[] {
  const hidden = new Set<string>();
  root.walkAtRules("container", (at) => {
    const m = at.params.match(/^\(max-width:\s*(\d+)px\)$/);
    if (!m || width > Number(m[1])) return;
    at.walkRules((rule) => {
      const hides = rule.nodes.some((n: any) => n.type === "decl" && n.prop === "display" && /none/.test(n.value));
      if (!hides) return;
      for (const sel of rule.selectors) {
        const pill = sel.match(/^\.chip-([a-z]+):not\(\.chip-active\)$/);
        if (pill) hidden.add(pill[1]);
      }
    });
  });
  return [...hidden].sort();
}

const PILLS = ["company", "date", "experience", "jobtype", "level", "salary", "source"];

describe("filter bar pills are reachable at every desktop width", () => {
  // 500: the bar's container at a 1024px window (the walk: 450-599). 820: at 1280 (the walk: under 900). 700 and 1000
  // sit between and above the old thresholds (600, 780, 900).
  for (const width of [450, 500, 599, 700, 779, 820, 899, 1000]) {
    it(`no inactive pill is hidden in a ${width}px container`, () => {
      expect(hiddenPillsAt(width)).toEqual([]);
    });
  }

  it("the phone (under 450px) keeps exactly the pills it hid before: every one, the Filters sheet is its entry point", () => {
    expect(hiddenPillsAt(390)).toEqual(PILLS);
  });
});
