import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { STATIC_LOGO_MAX_ASPECT, staticLogoFor, withStaticCandidate } from "../staticLogoFallback";
import { STATIC_LOGO_FILES, STATIC_LOGO_NON_SQUARE } from "../staticLogoFiles";

/** PNG pixel size straight from the IHDR header: width and height are the two uint32s at bytes 16 and 20. */
function pngSize(file: string): { width: number; height: number } {
  const head = readFileSync(join(process.cwd(), "public/company-logos-static", file)).subarray(0, 24);
  expect(head.subarray(1, 4).toString("latin1")).toBe("PNG");
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

const aspect = (f: string) => {
  const { width, height } = pngSize(f);
  return Math.max(width, height) / Math.min(width, height);
};

describe("static logo fallback", () => {
  it("list matches the folder", () => {
    const dir = join(process.cwd(), "public/company-logos-static");
    const onDisk = readdirSync(dir).filter((f) => /^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+\.png$/.test(f)).sort();
    expect([...STATIC_LOGO_FILES].sort()).toEqual(onDisk);
  });
  it("maps a listed domain and ignores unknown ones", () => {
    const f = STATIC_LOGO_FILES.find((x) => !STATIC_LOGO_NON_SQUARE.includes(x))!;
    const d = f.replace(/\.png$/, "");
    expect(staticLogoFor(d)).toBe(`/company-logos-static/${f}`);
    expect(staticLogoFor(`WWW.${d}`)).toBe(`/company-logos-static/${f}`);
    expect(staticLogoFor("not-mirrored.example")).toBeNull();
    expect(staticLogoFor(null)).toBeNull();
  });
  it("skips mirrored files that are wordmarks rather than marks", () => {
    expect(STATIC_LOGO_NON_SQUARE.length).toBeGreaterThan(0);
    // Every excluded file really is wider than the tile allows.
    for (const f of STATIC_LOGO_NON_SQUARE) expect(aspect(f)).toBeGreaterThan(STATIC_LOGO_MAX_ASPECT);
    // Every file not excluded really is within it, so the list cannot drift from the folder.
    const excluded = new Set(STATIC_LOGO_NON_SQUARE);
    for (const f of STATIC_LOGO_FILES) if (!excluded.has(f)) expect(aspect(f)).toBeLessThanOrEqual(STATIC_LOGO_MAX_ASPECT);
    // A wordmark domain maps to no static candidate at all: the tile keeps its letter instead of smearing.
    const wide = STATIC_LOGO_NON_SQUARE[0].replace(/\.png$/, "");
    expect(staticLogoFor(wide)).toBeNull();
    expect(staticLogoFor("particle41.com")).toBeNull();
  });
  it("sits after stored/job logos and after the domain service", () => {
    const c = ["https://x/stored.png", "https://third.party/a.png", "https://unavatar.io/a.com?fallback=false"];
    expect(withStaticCandidate(c, "/company-logos-static/a.com.png")).toEqual([...c, "/company-logos-static/a.com.png"]);
    expect(withStaticCandidate([c[1]], "/s.png")).toEqual([c[1], "/s.png"]);
    expect(withStaticCandidate(c, null)).toEqual(c);
    expect(withStaticCandidate(["/s.png"], "/s.png")).toEqual(["/s.png"]);
  });
});
