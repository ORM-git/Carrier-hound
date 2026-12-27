import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// "Loading Positions..." is driven by loadingMore. loadAhead must clear it on every exit of a chain that still
// belongs to the current query, including an unexpected throw and a "stale" outcome on the current generation.
describe("loadAhead always clears the Loading Positions label", () => {
  const src = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");
  const start = src.indexOf("const loadAhead = async () => {");
  const body = src.slice(start, src.indexOf("const reachPage", start));
  it("wraps the request chain so a throw becomes the error (Retry) outcome", () => {
    expect(body).toMatch(/try \{\s*while \(!stalled/);
    expect(body).toMatch(/\} catch \{[\s\S]*?outcome = "error";/);
  });
  it("only a superseded generation skips clearing; stale on the current generation clears first", () => {
    const i = body.indexOf("if (gen !== chainGenRef.current) return;");
    const j = body.indexOf("setLoadingMore(false);", i);
    const k = body.indexOf('if (outcome === "stale") return;', j);
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
    expect(k).toBeGreaterThan(j);
  });
});
