// @vitest-environment jsdom
// Founder's landing-page changes, approved by the owner on 11 Dec ("jo wo bol rahe he wo kardo"):
// 1. the hero subline, word for word;
// 2. the outlined "See my Ideal Match" button gone from the Free preview section, lime "View Jobs" kept;
// 3. a lime "View Job Radar" button under the globe, matching the other two feature CTAs, going to the
//    existing payment page (/pricing).
// The page itself cannot be rendered in jsdom (the globe is a canvas/WebGL runtime), so this is a contract test
// over the page source plus the shared stylesheet token. Each assertion fails if its change is reverted.
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

const page = readFileSync("src/app/page.tsx", "utf8");
const css = readFileSync("src/styles/careermonke-landing-v2.css", "utf8");

describe("landing page: founder's three changes", () => {
  it("uses her exact hero subline", () => {
    // Re-cut 29 Dec 2026: the owner removed "AI-matched" and "tailored" from the site, and this is the line the
    // sweep lane gave as the replacement, verbatim. The cell keeps its job - the subline is exactly his words,
    // not a paraphrase - with the words he now wants.
    const sub = page.match(/<p className="sub">([^<]*)<\/p>/);
    expect(sub).toBeTruthy();
    expect(sub![1]).toBe(
      "Find jobs from employers that match your actual skills"
    );
  });

  it("drops the tailoring claim from the comparison row", () => {
    // Owner, 29 Dec 2026: no "AI tailor resume or tailored cover letter" anywhere on the site. The row said
    // "Hours spent tailoring bullets"; it says "rewriting" now. Both halves are asserted - the new string is
    // present and the old one is gone - because a cell that only checks the absence would pass on a page that had
    // lost the row entirely.
    expect(page).toContain("Hours spent rewriting every bullet");
    expect(page).not.toContain("Hours spent tailoring bullets");
  });

  it("no longer offers See my Ideal Match anywhere on the page", () => {
    expect(page.includes("See my Ideal Match")).toBe(false);
  });

  it("keeps exactly one button in the Free preview row, the lime View Jobs", () => {
    const row = page.match(/<div className="cta-btns">([\s\S]*?)<\/div>/);
    expect(row).toBeTruthy();
    const anchors = row![1].match(/<a\b/g) || [];
    expect(anchors).toHaveLength(1);
    expect(row![1]).toContain("btn btn-white");
    expect(row![1]).toContain("View Jobs");
  });

  it("adds a View Job Radar CTA under the globe that goes to the payment page", () => {
    const globe = page.match(/id="globeDemo"[\s\S]*?<\/article>/);
    expect(globe).toBeTruthy();
    const cta = globe![0].match(/<a className="([^"]*)" href="([^"]*)">View Job Radar/);
    expect(cta).toBeTruthy();
    expect(cta![1]).toBe("btn btn-ghost d-cta");
    expect(cta![2]).toBe("/pricing");
  });

  it("keeps the radar CTA on the same lime token, size and shape as the other two feature CTAs", () => {
    // The three feature CTAs all carry .d-cta; .d-cta paints the shared --cta lime over .btn-ghost's outline.
    const demoCtas = page.match(/className="btn btn-ghost d-cta"/g) || [];
    expect(demoCtas).toHaveLength(3);
    expect(css).toContain("--cta:#D8FF49");
    const dCta = css.match(/\.cmv2 \.d-cta\{([^}]*)\}/);
    expect(dCta).toBeTruthy();
    expect(dCta![1]).toContain("background:var(--cta)");
    expect(dCta![1]).toContain("height:54px");
    expect(dCta![1]).toContain("min-width:230px");
  });
});
