/**
 * 28 Dec 2026: a 25-row page imported the same HMAC key 25 times, one company id at a time, because the import sat
 * inside computeCompanyGroupId and buildCompanyGroupIdMap awaited it per id. Measured at 671 ms of an 879 ms
 * signed-in Free cache hit on which `db`, `map` and `session` all read 0 - no query, no loop, just an async crypto
 * round trip per row.
 *
 * These cells pin the shape that made it cheap, in the direction the defect occurred: the number of key imports a page
 * causes. A cell that only compared output values would pass on the slow version, because the fix changes no value.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCompanyGroupIdMap, computeCompanyGroupId } from "../capping";

// A fresh secret per cell, so the module-level key cache cannot answer for a previous test and make the count zero.
const freshSecret = () => `page-import-${Math.random().toString(36).slice(2)}-${Date.now()}`;

describe("company group ids: one key import per page, not one per id", () => {
  afterEach(() => vi.restoreAllMocks());

  it("imports the key once for five ids", async () => {
    const spy = vi.spyOn(crypto.subtle, "importKey");
    const map = await buildCompanyGroupIdMap(["c1", "c2", "c3", "c4", "c5"], freshSecret());
    expect(map.size).toBe(5);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("imports nothing more for a second page on the same secret", async () => {
    const secret = freshSecret();
    await buildCompanyGroupIdMap(["c1"], secret);
    const spy = vi.spyOn(crypto.subtle, "importKey");
    await buildCompanyGroupIdMap(["c2", "c3"], secret);
    expect(spy).toHaveBeenCalledTimes(0);
  });

  it("keeps two secrets apart: the same company id gets a different group id under each", async () => {
    const a = await buildCompanyGroupIdMap(["comp-1"], freshSecret());
    const b = await buildCompanyGroupIdMap(["comp-1"], freshSecret());
    expect(a.get("comp-1")).toHaveLength(12);
    expect(b.get("comp-1")).toHaveLength(12);
    expect(a.get("comp-1")).not.toBe(b.get("comp-1"));
  });

  it("signs the same values the single-id path returns, and collapses duplicates", async () => {
    const secret = freshSecret();
    const map = await buildCompanyGroupIdMap(["comp-1", "comp-2", "comp-1"], secret);
    expect(map.size).toBe(2);
    expect(map.get("comp-1")).toBe(await computeCompanyGroupId("comp-1", secret));
    expect(map.get("comp-2")).toBe(await computeCompanyGroupId("comp-2", secret));
  });

  it("still fails closed on a missing secret when there is something to convert", async () => {
    await expect(buildCompanyGroupIdMap(["comp-1"], "")).rejects.toThrow();
    expect((await buildCompanyGroupIdMap([null, undefined, ""], null)).size).toBe(0);
  });
});
