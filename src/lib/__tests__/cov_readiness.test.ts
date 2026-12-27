import { describe, expect, it } from "vitest";
import { evaluateReadiness, parseTimeoutMs } from "../health/readiness";

describe("cov: health/readiness parseTimeoutMs", () => {
  it("parses positive integers, trimming whitespace", () => {
    expect(parseTimeoutMs("250")).toBe(250);
    expect(parseTimeoutMs("  1500 ")).toBe(1500);
  });

  it("returns null for missing, zero, negative, fractional, non-numeric and unsafe values", () => {
    for (const raw of [undefined, "", " ", "0", "-5", "1.5", "1e3", "abc", "12ms", "9007199254740993"]) {
      expect(parseTimeoutMs(raw)).toBeNull();
    }
  });
});

describe("cov: health/readiness evaluateReadiness", () => {
  const base = { env: { A: "1", B: "2" }, requiredEnv: ["A", "B"], timeoutMs: null };

  it("is ready when env is present and the probe resolves true", async () => {
    const res = await evaluateReadiness({ ...base, probeDatabase: async () => true });
    expect(res).toEqual({ ready: true, checks: { env: "ok", database: "ok" } });
  });

  it("skips the probe entirely when a required name is missing or blank", async () => {
    let called = 0;
    const probe = async () => {
      called++;
      return true;
    };
    for (const env of [{ A: "1" }, { A: "1", B: "   " }, { A: "1", B: undefined }]) {
      const res = await evaluateReadiness({ ...base, env, probeDatabase: probe });
      expect(res).toEqual({ ready: false, checks: { env: "fail", database: "skipped" } });
    }
    expect(called).toBe(0);
  });

  it("treats an empty requiredEnv list as env ok", async () => {
    const res = await evaluateReadiness({ ...base, env: {}, requiredEnv: [], probeDatabase: async () => true });
    expect(res.checks.env).toBe("ok");
    expect(res.ready).toBe(true);
  });

  it("fails the database check when the probe resolves false, rejects or throws synchronously", async () => {
    const probes = [
      async () => false,
      async () => {
        throw new Error("db down");
      },
      (() => {
        throw new Error("sync throw");
      }) as unknown as () => Promise<boolean>,
    ];
    for (const probeDatabase of probes) {
      const res = await evaluateReadiness({ ...base, probeDatabase });
      expect(res).toEqual({ ready: false, checks: { env: "ok", database: "fail" } });
    }
  });

  it("only accepts a literal true from the probe", async () => {
    const res = await evaluateReadiness({
      ...base,
      probeDatabase: (async () => "true") as unknown as () => Promise<boolean>,
    });
    expect(res.checks.database).toBe("fail");
  });

  it("fails when the probe outlives the timeout", async () => {
    const res = await evaluateReadiness({
      ...base,
      timeoutMs: 10,
      probeDatabase: () => new Promise<boolean>(() => {}),
    });
    expect(res).toEqual({ ready: false, checks: { env: "ok", database: "fail" } });
  });

  it("passes when the probe answers before the timeout", async () => {
    const res = await evaluateReadiness({ ...base, timeoutMs: 1000, probeDatabase: async () => true });
    expect(res.ready).toBe(true);
  });

  it("never echoes env values or error text in the result", async () => {
    const res = await evaluateReadiness({
      env: { KEY: "secret-value" },
      requiredEnv: ["KEY"],
      timeoutMs: null,
      probeDatabase: async () => {
        throw new Error("password=hunter2");
      },
    });
    const text = JSON.stringify(res);
    expect(text).not.toContain("secret-value");
    expect(text).not.toContain("hunter2");
  });
});
