import { describe, expect, it, beforeEach } from "vitest";
import { loadRuntimeControls, validateControl, effectiveDisabled, effectiveNumber, _resetRuntimeControlsCache } from "../runtimeControls";

const client = (res: any, throws = false) => ({ from: () => ({ select: async () => { if (throws) throw new Error("x"); return res; } }) });

describe("runtime controls", () => {
  beforeEach(() => _resetRuntimeControlsCache());
  it("validates values", () => {
    expect(validateControl("ai_disabled", true)).toBe(true);
    expect(validateControl("ai_disabled", "true")).toBeUndefined();
    expect(validateControl("ai_daily_token_cap", 0)).toBeUndefined();
    expect(validateControl("ai_daily_token_cap", 1.5)).toBeUndefined();
    expect(validateControl("ai_max_concurrency", 5000)).toBeUndefined();
    expect(validateControl("nope", 1)).toBeUndefined();
  });
  it("falls back to empty on missing table, thrown error or bad rows", async () => {
    expect(await loadRuntimeControls(client({ data: null, error: { message: "relation does not exist" } }))).toEqual({});
    _resetRuntimeControlsCache();
    expect(await loadRuntimeControls(client(null, true))).toEqual({});
    _resetRuntimeControlsCache();
    expect(await loadRuntimeControls(client({ data: [{ key: "ai_max_concurrency", value: -3 }, { key: "zzz", value: 1 }] }))).toEqual({});
    _resetRuntimeControlsCache();
    expect(await loadRuntimeControls(undefined)).toEqual({});
  });
  it("falls back to env when the read hangs past the timeout", async () => {
    const hang = { from: () => ({ select: () => new Promise(() => {}) }) };
    const t0 = Date.now();
    expect(await loadRuntimeControls(hang)).toEqual({});
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it("caches for 30s then reloads", async () => {
    let n = 0;
    const c = { from: () => ({ select: async () => { n++; return { data: [{ key: "ai_max_concurrency", value: 7 }] }; } }) };
    expect(await loadRuntimeControls(c, 1000)).toEqual({ ai_max_concurrency: 7 });
    await loadRuntimeControls(c, 20000);
    expect(n).toBe(1);
    await loadRuntimeControls(c, 31001);
    expect(n).toBe(2);
  });
  it("env true always wins for the kill switch; numbers override only when set", () => {
    expect(effectiveDisabled(true, { ai_disabled: false })).toBe(true);
    expect(effectiveDisabled(false, { ai_disabled: true })).toBe(true);
    expect(effectiveDisabled(false, {})).toBe(false);
    expect(effectiveNumber(25, {}, "ai_max_concurrency")).toBe(25);
    expect(effectiveNumber(25, { ai_max_concurrency: 4 }, "ai_max_concurrency")).toBe(4);
    expect(effectiveNumber(25, { ai_max_concurrency: 90 }, "ai_max_concurrency")).toBe(25);
  });
});
