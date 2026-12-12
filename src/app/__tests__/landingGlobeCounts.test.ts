// The globe in "Find jobs globally & locally" used to draw twelve hardcoded sample cities with no data behind them.
// It now shows a real count per hub, taken from /api/radar - the aggregate that already maps public.jobs through
// resolveLocation/TRUSTED_CITIES - and reuses that mapping instead of inventing a LIKE per marker.
//
// This is a contract test over the shipped script, because the globe itself is a WebGL runtime jsdom cannot run.
// Each assertion fails if the live wiring is reverted: a marker id that is not a trusted city, a hardcoded number,
// a different data source, or a fallback that prints a zero when the request fails.
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

import { TRUSTED_CITIES } from "@/lib/geo/cities";

const globe = readFileSync("public/landing/cm-globe.js", "utf8");
const trustedIds = new Set(TRUSTED_CITIES.map((c) => c.id));

/** The marker table: [id, category, label, [lat, lon]] entries. */
function markers(): Array<{ id: string; label: string }> {
  const start = globe.indexOf("const M=[");
  expect(start).toBeGreaterThan(-1);
  const end = globe.indexOf("];", start);
  const literal = globe.slice(start, end);
  const out: Array<{ id: string; label: string }> = [];
  for (const m of literal.matchAll(/\['([a-z0-9-]+)','([a-z]+)','([^']+)',\[/g)) {
    out.push({ id: m[1], label: m[3] });
  }
  return out;
}

describe("landing globe: real counts per hub", () => {
  it("draws twelve hubs", () => {
    expect(markers()).toHaveLength(12);
  });

  it("gives every hub a TRUSTED_CITIES id, so its number comes from the shared location mapping", () => {
    for (const m of markers()) {
      expect(trustedIds.has(m.id), `${m.id} (${m.label}) is not a TRUSTED_CITIES id`).toBe(true);
    }
  });

  it("keeps the four hubs that carry the geographic spread", () => {
    const labels = markers().map((m) => m.label);
    for (const city of ["London", "Paris", "Toronto", "Mumbai"]) {
      expect(labels).toContain(city);
    }
  });

  it("takes the numbers from /api/radar and nothing else", () => {
    // The call must be the live one, not a short-circuited or commented-out fetch.
    expect(globe).toContain("try{fetch('/api/radar',{headers:{accept:'application/json'}}).then");
    expect(globe).toContain("counts.set(c.id,c.totalCount)");
    expect(globe).toContain("paintCounts()");
  });

  it("writes the count into the existing label pill rather than adding markup", () => {
    // The pin template is unchanged: icon, dot, <b>label</b>. The number is appended to that label's text.
    expect(globe).toContain('<span class="gp-ic">');
    expect(globe).toMatch(/<b>\$\{city\}<\/b><\/div>/);
    expect(globe).toContain("b.textContent=M[i][2]+' · '+n.toLocaleString('en-US')");
  });

  it("never prints a zero or a number of its own when the request fails", () => {
    // Only a positive number from the payload paints anything; a failed fetch leaves the plain city name.
    expect(globe).toContain("if(typeof n!=='number'||!(n>0))return;");
    // No count is hardcoded anywhere in the marker table or the pin template.
    for (const m of markers()) {
      expect(m.label).not.toMatch(/\d/);
    }
  });
});
