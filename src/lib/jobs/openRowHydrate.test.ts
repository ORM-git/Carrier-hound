import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { OPEN_ROW_CARD_FIELDS, OPEN_ROW_HYDRATE_COLUMNS } from "./openRowHydrate";

const selectedColumns = OPEN_ROW_HYDRATE_COLUMNS.split(",").map((column) => column.trim());

describe("the open-row hydrate select", () => {
  // The cell this list exists for: a card field whose column is dropped from the select list reads undefined on live,
  // and a hand-built row in a card test cannot catch it. This reads the select list itself.
  it("selects every column the open card reads", () => {
    const missing = Object.entries(OPEN_ROW_CARD_FIELDS)
      .filter(([, column]) => !selectedColumns.includes(column))
      .map(([field, column]) => `${field} reads ${column}`);

    expect(missing).toEqual([]);
  });

  it("carries the apply destination, whose absence sent an open card to the paywall", () => {
    expect(selectedColumns).toContain("apply_url");
  });

  it("is the select the recommended route actually issues, so the list cannot drift from the read", () => {
    const route = readFileSync("src/app/api/jobs/recommended/route.ts", "utf8");

    expect(route).toContain("select(OPEN_ROW_HYDRATE_COLUMNS)");
    // The shape before the fix: id and the company mark, no apply destination.
    expect(route).not.toContain('select("id, companies(logo_url)")');
  });
});
