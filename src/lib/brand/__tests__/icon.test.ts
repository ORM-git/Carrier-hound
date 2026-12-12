import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND_ICON_SRC, brandIconSrc } from "../icon";

// Independent of the implementation: hash the artwork the same way a reader would.
const iconPath = path.resolve(process.cwd(), "src/app/icon.png");
const artworkVersion = createHash("sha256").update(readFileSync(iconPath)).digest("hex").slice(0, 10);

describe("brand icon URL", () => {
  it("never emits the bare fixed path", () => {
    expect(BRAND_ICON_SRC).not.toBe("/icon.png");
    expect(BRAND_ICON_SRC).toMatch(/^\/icon\.png\?v=[A-Za-z0-9]+$/);
  });

  it("changes the URL when the version changes, so a new icon is a new URL", () => {
    expect(brandIconSrc("aaaaaaaaaa")).not.toBe(brandIconSrc("bbbbbbbbbb"));
    expect(brandIconSrc("aaaaaaaaaa")).toBe("/icon.png?v=aaaaaaaaaa");
  });

  it("takes its build version from the icon file's bytes, not a hand-maintained string", async () => {
    // Load the real build config: whatever ships must derive the version from the artwork,
    // so replacing src/app/icon.png changes the URL with nobody remembering to bump it.
    const configPath = path.resolve(process.cwd(), "next.config.mjs");
    const config = await import(/* @vite-ignore */ configPath);
    const builtVersion = config.default?.env?.NEXT_PUBLIC_BRAND_ICON_VERSION;
    expect(builtVersion).toMatch(/^[0-9a-f]{10}$/);
    expect(builtVersion).toBe(artworkVersion);
  });
});
