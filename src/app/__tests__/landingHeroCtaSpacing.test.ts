import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

// 12 Dec: at 390x844 the hero's lime "View Jobs" button sat on top of the second preview card,
// covering its lower edge. The mobile rule pulled the CTA up over the deck by 22px; the deck is a
// 322px clipped stack, so the pull landed on the card. The CTA must never be pulled up on phones.
const css = readFileSync("src/styles/careermonke-landing-v2.css", "utf8");

describe("landing hero CTA spacing on phones", () => {
  it("does not pull the mobile CTA up over the job deck", () => {
    const base = css.match(/\.cmv2 \.hero-cta\{position:relative;z-index:2;margin-top:(-?\d+)px;/);
    expect(base).toBeTruthy();
    expect(Number(base![1])).toBeGreaterThanOrEqual(0);
  });

  it("keeps the desktop CTA offset as it was", () => {
    expect(css).toContain(".cmv2 .hero-cta{margin-top:32px;justify-content:flex-start}");
  });
});
