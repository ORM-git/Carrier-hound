import { describe, expect, it } from "vitest";
import { postedAtWriteColumns } from "../postedAtWrite";

describe("postedAtWriteColumns", () => {
  it("omits the key for a job whose best date is first_seen_at", () => {
    expect(postedAtWriteColumns({ postedAt: null, fromFirstSeen: true })).toEqual({});
  });

  it("keeps an explicit null for every other adapter, so unknown stays unknown", () => {
    expect(postedAtWriteColumns({ postedAt: null, fromFirstSeen: false })).toEqual({ posted_at: null });
    expect(postedAtWriteColumns({ postedAt: null, fromFirstSeen: undefined })).toEqual({ posted_at: null });
  });

  it("writes a real source date even when the flag is set", () => {
    expect(postedAtWriteColumns({ postedAt: "2026-01-02T00:00:00.000Z", fromFirstSeen: true })).toEqual({
      posted_at: "2026-01-02T00:00:00.000Z",
    });
  });
});
