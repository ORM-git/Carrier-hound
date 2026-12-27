import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const DOC = readFileSync(path.join(ROOT, "docs/hot-path-complexity-review.md"), "utf8");

/** Rows of the Paths 4-10 table: | path | `file` | work | bound | `token` | */
function reviewedRows(): Array<{ file: string; token: string }> {
  const section = DOC.split("## Paths 4-10")[1]?.split("\n## ")[0] ?? "";
  const rows: Array<{ file: string; token: string }> = [];
  for (const line of section.split("\n")) {
    if (!line.startsWith("| ") || line.startsWith("| Path") || line.startsWith("| ---")) continue;
    const cells = line.split("|").map((c) => c.trim());
    const file = /^`([^`]+)`$/.exec(cells[2] ?? "")?.[1];
    const token = /^`([^`]+)`$/.exec(cells[5] ?? "")?.[1];
    if (file && token) rows.push({ file, token });
  }
  return rows;
}

describe("hot-path complexity review guard (Backend row: Big-O Hot-path Review)", () => {
  const rows = reviewedRows();

  it("registers seven reviewed admin and cron paths", () => {
    expect(rows.length).toBe(7);
  });

  it.each(rows)("$file still contains its documented bound: $token", ({ file, token }) => {
    const full = path.join(ROOT, file);
    expect(existsSync(full)).toBe(true);
    expect(readFileSync(full, "utf8")).toContain(token);
  });

  it("keeps the AI routes listed as unreviewed so the row cannot read as complete", () => {
    expect(DOC).toContain("src/app/api/ai/route.ts");
    expect(DOC).toMatch(/row stays PARTIAL/);
  });
});
