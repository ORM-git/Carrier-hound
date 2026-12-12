import { describe, expect, it } from "vitest";
import { mergePoolArms } from "@/lib/jobs/poolArms";

const row = (id: string, posted_at: string | null) => ({ id, posted_at });

describe("mergePoolArms", () => {
  it("collapses a row that both arms returned", () => {
    // The remote arm and the country arm both carry this one: a remote job with a saved country code.
    const merged = mergePoolArms([[row("both", "2026-12-10T00:00:00Z")], [row("both", "2026-12-10T00:00:00Z")]], 1000);
    expect(merged.map((r) => r.id)).toEqual(["both"]);
  });

  it("orders the merged list by posted_at DESC NULLS LAST then id DESC, not by arm", () => {
    const merged = mergePoolArms(
      [[row("a", "2026-12-01T00:00:00Z"), row("c", null)], [row("b", "2026-12-05T00:00:00Z"), row("d", "2026-12-01T00:00:00Z")]],
      1000
    );
    expect(merged.map((r) => r.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("cuts to the bound after ordering, not before", () => {
    const merged = mergePoolArms([[row("old", "2026-01-01T00:00:00Z")], [row("new", "2026-12-01T00:00:00Z")]], 1);
    expect(merged.map((r) => r.id)).toEqual(["new"]);
  });
});
