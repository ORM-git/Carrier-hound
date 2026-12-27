import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const sheet = readFileSync(path.join(ROOT, "src/components/jobs/PreferencesSheet.tsx"), "utf8");

describe("iOS Safari input zoom (text controls under 16px zoom the page on focus)", () => {
  const controls = Array.from(sheet.matchAll(/<(?:input|select|textarea)\b[\s\S]*?(?<!=)>/g))
    .map((m) => m[0])
    .filter((t) => !/type="(?:checkbox|radio|range|hidden)"/.test(t));

  it("finds the text, search, select and number controls in the preferences sheet", () => {
    expect(controls.length).toBeGreaterThanOrEqual(5);
  });

  it("no text control uses a font size below 16px on mobile", () => {
    for (const control of controls) {
      expect(control).not.toMatch(/(?<![:\w-])text-\[(?:1[0-5]|[1-9])px\]/);
      expect(control).not.toMatch(/(?<![:\w-])text-(?:xs|sm)(?![\w-])/);
    }
  });

  it("keeps pinch zoom available (no maximum-scale or user-scalable=no in the viewport)", () => {
    const layout = readFileSync(path.join(ROOT, "src/app/layout.tsx"), "utf8");
    const viewport = layout.split("export const viewport")[1]?.split("};")[0] ?? "";
    expect(viewport).not.toMatch(/maximumScale|userScalable/);
  });
});
