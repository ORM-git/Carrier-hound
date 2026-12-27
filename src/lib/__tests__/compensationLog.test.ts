import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { recordCompensation, toCompensationRow } from "../saga/compensationLog";

describe("compensation log helper", () => {
  it("normalizes a valid entry and redacts sensitive detail keys", () => {
    const row = toCompensationRow({
      saga: "ai_generation", step: "refund_quota", refId: "gen_123", status: "succeeded",
      detail: { units: 2, email: "a@b.co", apiToken: "x" },
    });
    expect(row).toEqual({
      saga: "ai_generation", step: "refund_quota", ref_id: "gen_123", status: "succeeded", attempt: 1,
      detail: { units: 2, email: "[REDACTED]", apiToken: "[REDACTED]" },
    });
  });
  it("rejects bad names, statuses, refs and attempts", () => {
    const ok = { saga: "s", step: "t", status: "failed" as const };
    expect(toCompensationRow({ ...ok, saga: "Bad Name" })).toBeNull();
    expect(toCompensationRow({ ...ok, step: "" })).toBeNull();
    expect(toCompensationRow({ ...ok, status: "done" as never })).toBeNull();
    expect(toCompensationRow({ ...ok, refId: "has space" })).toBeNull();
    expect(toCompensationRow({ ...ok, attempt: 0 })).toBeNull();
  });
  it("inserts one row and reports ok", async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    const from = vi.fn().mockReturnValue({ insert });
    expect(await recordCompensation({ saga: "s", step: "t", status: "started" }, { from })).toEqual({ ok: true });
    expect(from).toHaveBeenCalledWith("compensation_log");
    expect(insert).toHaveBeenCalledTimes(1);
  });
  it("never throws: db error, thrown error and invalid entry all return ok false", async () => {
    const e1 = { from: () => ({ insert: async () => ({ error: { code: "42P01" } }) }) };
    const e2 = { from: () => { throw new Error("boom"); } };
    expect(await recordCompensation({ saga: "s", step: "t", status: "failed" }, e1)).toEqual({ ok: false });
    expect(await recordCompensation({ saga: "s", step: "t", status: "failed" }, e2)).toEqual({ ok: false });
    expect(await recordCompensation({ saga: "BAD", step: "t", status: "failed" }, e1)).toEqual({ ok: false });
  });
  it("is not imported by any live route yet", () => {
    const root = path.resolve(__dirname, "..", "..", "..");
    for (const f of ["src/app/api/billing/razorpay/webhook/route.ts", "src/app/api/ai/route.ts"]) {
      expect(readFileSync(path.join(root, f), "utf8")).not.toContain("saga/compensationLog");
    }
  });
});
