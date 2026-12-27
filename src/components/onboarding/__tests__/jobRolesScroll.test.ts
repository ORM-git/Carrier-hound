import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// The desktop two-pane wrapper sits in a flex row whose height comes from max-h, not an explicit height.
// h-full there resolves to auto, the panes grow to content, overflow-hidden clips them and the role list cannot scroll.
describe("Job roles modal desktop panes can scroll", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../JobFunctionBottomSheet.tsx"), "utf-8");
  it("desktop wrapper stretches to the bounded row instead of h-full", () => {
    const m = /<div className="(hidden lg:flex [^"]*)">/.exec(src)!;
    expect(m).toBeTruthy();
    expect(m[1]).toContain("self-stretch");
    expect(m[1]).toContain("min-h-0");
    expect(m[1]).not.toMatch(/\bh-full\b/);
  });
  it("both panes are shrinkable scroll containers", () => {
    expect(src).toMatch(/flex-1 min-h-0 overflow-y-auto p-5 sm:p-6/);
    expect(src).toMatch(/max-w-\[280px\] min-h-0 [^"]*overflow-y-auto/);
  });
});
