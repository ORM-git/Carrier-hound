import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { staticLogoFor, withStaticCandidate } from "../staticLogoFallback";
import { STATIC_LOGO_FILES } from "../staticLogoFiles";

describe("static logo fallback", () => {
  it("list matches the folder", () => {
    const dir = join(process.cwd(), "public/company-logos-static");
    const onDisk = readdirSync(dir).filter((f) => /^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+\.png$/.test(f)).sort();
    expect([...STATIC_LOGO_FILES].sort()).toEqual(onDisk);
  });
  it("maps a listed domain and ignores unknown ones", () => {
    const f = STATIC_LOGO_FILES[0];
    const d = f.replace(/\.png$/, "");
    expect(staticLogoFor(d)).toBe(`/company-logos-static/${f}`);
    expect(staticLogoFor(`WWW.${d}`)).toBe(`/company-logos-static/${f}`);
    expect(staticLogoFor("not-mirrored.example")).toBeNull();
    expect(staticLogoFor(null)).toBeNull();
  });
  it("sits after stored/job logos and before the domain service", () => {
    const c = ["https://x/stored.png", "https://third.party/a.png", "https://unavatar.io/a.com?fallback=false"];
    expect(withStaticCandidate(c, "/company-logos-static/a.com.png", c[2])).toEqual([c[0], c[1], "/company-logos-static/a.com.png", c[2]]);
    expect(withStaticCandidate([c[1]], "/s.png", null)).toEqual([c[1], "/s.png"]);
    expect(withStaticCandidate(c, null, c[2])).toEqual(c);
  });
});
