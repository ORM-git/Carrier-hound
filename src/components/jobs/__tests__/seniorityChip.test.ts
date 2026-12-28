import { describe, expect, it } from "vitest";
import { seniorityChipText } from "../seniorityChip";

describe("seniorityChipText", () => {
  // Two-thirds of active rows carried the literal string before #3816, so this is the common case, not an edge one.
  it("does not draw for the stored string 'unknown'", () => {
    expect(seniorityChipText("unknown")).toBeNull();
    expect(seniorityChipText("Unknown")).toBeNull();
    expect(seniorityChipText("  UNKNOWN ")).toBeNull();
  });

  // The cell that catches a guard which got too broad: a real level must still draw.
  it("still draws a real level", () => {
    expect(seniorityChipText("senior")).toBe("senior");
    expect(seniorityChipText("Director")).toBe("Director");
    expect(seniorityChipText(" entry ")).toBe("entry");
  });

  it("does not draw for absent or empty values", () => {
    expect(seniorityChipText(null)).toBeNull();
    expect(seniorityChipText(undefined)).toBeNull();
    expect(seniorityChipText("")).toBeNull();
    expect(seniorityChipText("   ")).toBeNull();
  });
});
