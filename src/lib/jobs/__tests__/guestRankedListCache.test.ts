import { describe, expect, it } from "vitest";
import {
  GUEST_RANKED_LIST_MAX_ENTRIES,
  GUEST_RANKED_LIST_TTL_MS,
  GuestRankedListCache,
  guestRankedListKey,
} from "../guestRankedListCache";

describe("guestRankedListCache (guest continuation-page fix)", () => {
  it("returns the cached id order inside the TTL", () => {
    const c = new GuestRankedListCache(() => 1000);
    c.set("k", ["a", "b", "c"]);
    expect(c.get("k")).toEqual(["a", "b", "c"]);
  });

  it("expires entries at the TTL and forgets them", () => {
    let t = 1000;
    const c = new GuestRankedListCache(() => t);
    c.set("k", ["a"]);
    t += GUEST_RANKED_LIST_TTL_MS - 1;
    expect(c.get("k")).toEqual(["a"]);
    t += 1;
    expect(c.get("k")).toBeNull();
    expect(c.size).toBe(0);
  });

  it("never hands a caller the stored array to mutate", () => {
    const c = new GuestRankedListCache(() => 1000);
    const ids = ["a", "b"];
    c.set("k", ids);
    ids.push("x");
    expect(c.get("k")).toEqual(["a", "b"]);
  });

  it("evicts the oldest insert past the entry bound", () => {
    const c = new GuestRankedListCache(() => 1000);
    for (let i = 0; i < GUEST_RANKED_LIST_MAX_ENTRIES + 5; i++) c.set(`k${i}`, [`id${i}`]);
    expect(c.size).toBe(GUEST_RANKED_LIST_MAX_ENTRIES);
    expect(c.get("k0")).toBeNull();
    expect(c.get(`k${GUEST_RANKED_LIST_MAX_ENTRIES + 4}`)).not.toBeNull();
  });

  it("key covers table, params and answers hash", () => {
    const base = { targetTable: "jobs", paramsSignature: "a=1", answersHash: "h" };
    const k = guestRankedListKey(base);
    expect(guestRankedListKey({ ...base })).toBe(k);
    expect(guestRankedListKey({ ...base, targetTable: "jobs_public" })).not.toBe(k);
    expect(guestRankedListKey({ ...base, paramsSignature: "a=2" })).not.toBe(k);
    expect(guestRankedListKey({ ...base, answersHash: "h2" })).not.toBe(k);
  });
});
