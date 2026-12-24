import { readdirSync, readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { workModelScope } from "../../../../scripts/utils/sanitizer";

describe("workModelScope: no evidence means empty, not onsite", () => {
  it.each([
    [false, "Pune, India", undefined, undefined],
    [false, "Unspecified", "", undefined],
    [false, null, null, undefined],
    [true, "Remote - India", undefined, "remote"],
    [false, "London (Hybrid)", undefined, "hybrid"],
    [false, "Onsite - Paris", undefined, "onsite"],
    // The spellings the sources' own workplace fields use.
    [false, "Austin, TX", "onsite", "onsite"],
    [false, "Austin, TX", "On-site", "onsite"],
    [false, "Austin, TX", "ON_SITE", "onsite"],
    [false, "Austin, TX", "ORA_ON_SITE", "onsite"],
    [false, "Austin, TX", "in_office", "onsite"],
    [false, "Austin, TX", "HYBRID", "hybrid"],
  ] as const)("remote=%s location=%s stated=%s -> %s", (remote, location, stated, expected) => {
    expect(workModelScope(remote, location, stated)).toBe(expected);
  });

  it("no writer falls back to onsite when a source says nothing", () => {
    const files = [
      ...readdirSync("scripts/adapters").filter((f) => f.endsWith(".ts")).map((f) => `scripts/adapters/${f}`),
      "scripts/ingest.ts",
      "scripts/board-ingest.ts",
    ];
    const guess = /:\s*'onsite'\s*[,;)]|\|\s*'onsite'\s*=\s*'onsite'/;
    for (const file of files) expect(readFileSync(file, "utf8"), file).not.toMatch(guess);
  });
});
