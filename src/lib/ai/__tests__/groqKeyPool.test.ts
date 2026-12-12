import { describe, expect, it } from "vitest";
import {
  GroqKeyPool,
  GroqKeysCoolingError,
  GroqKeysDeadError,
  GroqKeysMissingError,
  classifyGroqFailure,
  keyLabel,
  parseGroqKeys,
} from "../groqKeyPool";

const KEY_A = "gsk_test_A_aaaaaaaaaaaaaaaa";
const KEY_B = "gsk_test_B_bbbbbbbbbbbbbbbb";
const KEY_C = "gsk_test_C_cccccccccccccccc";

const httpError = (status: number, retryAfterMs?: number) =>
  Object.assign(new Error(`upstream ${status}`), { status }, retryAfterMs === undefined ? {} : { retryAfterMs });

describe("groq key pool: configuration", () => {
  it("reads GROQ_API_KEYS first, splitting on comma, semicolon, space or newline, trimmed", () => {
    const c = parseGroqKeys({ GROQ_API_KEYS: ` ${KEY_A} , ${KEY_B};\n${KEY_C}\n` });
    expect(c.source).toBe("pool");
    expect(c.keys).toEqual([KEY_A, KEY_B, KEY_C]);
  });
  it("drops duplicates, so one key cannot claim two shares of the budget", () => {
    const c = parseGroqKeys({ GROQ_API_KEYS: `${KEY_A},${KEY_A}, ${KEY_B}` });
    expect(c.keys).toEqual([KEY_A, KEY_B]);
  });
  it("falls back to the single key when the list is empty or absent", () => {
    expect(parseGroqKeys({ GROQ_API_KEYS: "   ", GROQ_API_KEY: KEY_A })).toEqual({ keys: [KEY_A], source: "single" });
    expect(parseGroqKeys({ GROQ_API_KEY: KEY_A })).toEqual({ keys: [KEY_A], source: "single" });
    expect(parseGroqKeys({ AI_PROVIDER_KEY: KEY_B })).toEqual({ keys: [KEY_B], source: "single" });
  });
  it("the pool wins over the single key when both are set", () => {
    expect(parseGroqKeys({ GROQ_API_KEYS: KEY_B, GROQ_API_KEY: KEY_A }).source).toBe("pool");
  });
  it("no configuration at all is a distinct, non-fatal state", async () => {
    const pool = GroqKeyPool.fromEnv({});
    expect(pool.snapshot()).toMatchObject({ source: "none", size: 0, ready: 0 });
    await expect(pool.run(async () => 1)).rejects.toBeInstanceOf(GroqKeysMissingError);
  });
});

describe("groq key pool: rotation", () => {
  it("a 429 cools that key and the call moves to the next key immediately", async () => {
    let clock = 1_000_000;
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B}` }, { now: () => clock });
    const seen: string[] = [];
    const result = await pool.run(async (_key, label) => {
      seen.push(label);
      if (label === keyLabel(0)) throw httpError(429, 30_000);
      return "ok";
    });
    expect(result).toBe("ok");
    expect(seen).toEqual([keyLabel(0), keyLabel(1)]);
    const snap = pool.snapshot();
    expect(snap.keys[0]).toMatchObject({ state: "cooling", readyInMs: 30_000, rateLimited: 1 });
    expect(snap.keys[1]).toMatchObject({ state: "ready", successes: 1 });
    clock += 30_000;
    expect(pool.snapshot().keys[0].state).toBe("ready");
  });

  it("a 429 without Retry-After cools for a growing default, capped", async () => {
    let clock = 0;
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: KEY_A }, { now: () => clock, defaultCoolMs: 1_000, maxCoolMs: 3_000 });
    for (const expected of [1_000, 2_000, 3_000]) {
      await expect(pool.run(async () => { throw httpError(429); })).rejects.toBeInstanceOf(GroqKeysCoolingError);
      expect(pool.snapshot().keys[0].readyInMs).toBe(expected);
      clock += expected;
    }
  });

  it("401/403 marks the key dead for the run, and it is never chosen again even after any cooldown", async () => {
    let clock = 0;
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B}` }, { now: () => clock });
    const result = await pool.run(async (_k, label) => {
      if (label === keyLabel(0)) throw httpError(401);
      return "ok";
    });
    expect(result).toBe("ok");
    clock += 10 * 60_000;
    expect(pool.snapshot().keys[0].state).toBe("dead");
    const second = await pool.run(async (_k, label) => {
      expect(label).toBe(keyLabel(1));
      return "again";
    });
    expect(second).toBe("again");
  });

  it("every key rejected means a dead pool, not a rate limit", async () => {
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B}` });
    await expect(pool.run(async () => { throw httpError(403); })).rejects.toBeInstanceOf(GroqKeysDeadError);
    expect(pool.snapshot()).toMatchObject({ ready: 0, cooling: 0, dead: 2 });
  });

  it("5xx is a provider fault: the same key is retried once, then the call moves on", async () => {
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B}` }, { sleep: async () => {} });
    const seen: string[] = [];
    const result = await pool.run(async (_k, label) => {
      seen.push(label);
      if (label === keyLabel(0)) throw httpError(503);
      return "ok";
    });
    expect(result).toBe("ok");
    expect(seen).toEqual([keyLabel(0), keyLabel(0), keyLabel(1)]);
    const snap = pool.snapshot();
    expect(snap.keys[0]).toMatchObject({ state: "ready", transientFailures: 2 });
    expect(snap.keys[1].successes).toBe(1);
  });

  it("a 5xx that clears on the retry never touches the second key", async () => {
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B}` }, { sleep: async () => {} });
    const seen: string[] = [];
    const result = await pool.run(async (_k, label) => {
      seen.push(label);
      if (seen.length === 1) throw httpError(503);
      return "ok";
    });
    expect(result).toBe("ok");
    expect(seen).toEqual([keyLabel(0), keyLabel(0)]);
    expect(pool.snapshot().keys[1].successes).toBe(0);
  });

  it("a 400 is fatal: it is rethrown at once and no other key is tried", async () => {
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B}` });
    let calls = 0;
    await expect(
      pool.run(async () => {
        calls++;
        throw httpError(400);
      })
    ).rejects.toThrow(/400/);
    expect(calls).toBe(1);
    expect(pool.snapshot().keys[1].successes).toBe(0);
  });

  it("all keys cooling reports how long until the first is ready, and the pool recovers after that wait", async () => {
    let clock = 0;
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B}` }, { now: () => clock });
    await expect(pool.run(async () => { throw httpError(429, 5_000); })).rejects.toMatchObject({ earliestReadyInMs: 5_000 });
    expect(pool.snapshot()).toMatchObject({ ready: 0, cooling: 2 });
    clock += 5_000;
    expect(await pool.run(async () => "back")).toBe("back");
  });

  it("sticky order: every call goes to key 1 while key 1 is healthy, and key 2 is never touched", async () => {
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B},${KEY_C}` });
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      await pool.run(async (_k, label) => {
        seen.push(label);
        return i;
      });
    }
    expect(seen).toEqual([keyLabel(0), keyLabel(0), keyLabel(0), keyLabel(0), keyLabel(0)]);
    const snap = pool.snapshot();
    expect(snap.ordering).toBe("sticky");
    expect(snap.keys[0].successes).toBe(5);
    expect(snap.keys[1].successes + snap.keys[2].successes).toBe(0);
  });

  it("sticky order: a cooled key 1 takes the work back as soon as it is ready, ahead of key 2", async () => {
    let clock = 0;
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B}` }, { now: () => clock });
    const seen: string[] = [];
    const call = (fail: boolean) =>
      pool.run(async (_k, label) => {
        seen.push(label);
        if (fail && label === keyLabel(0)) throw httpError(429, 10_000);
        return label;
      });
    await call(true); // key 1 cools, this call is served by key 2
    await call(false); // key 1 is still cooling, so key 2 serves again
    clock += 10_000; // key 1 is ready again
    await call(false); // and it takes the work back
    expect(seen).toEqual([keyLabel(0), keyLabel(1), keyLabel(1), keyLabel(0)]);
  });

  it("a pool of one behaves like the single key it replaces", async () => {
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEY: KEY_A });
    expect(pool.source).toBe("single");
    expect(await pool.run(async (key) => key)).toBe(KEY_A);
  });
});

describe("groq key pool: nothing leaks", () => {
  it("the snapshot and every label contain no key material", async () => {
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B}` });
    await pool.run(async (_k, label) => {
      if (label === keyLabel(0)) throw httpError(429, 1_000);
      return 1;
    });
    const printed = JSON.stringify(pool.snapshot());
    for (const key of [KEY_A, KEY_B]) {
      expect(printed).not.toContain(key);
      expect(printed).not.toContain(key.slice(0, 12));
    }
    expect(keyLabel(0)).toBe("groq key #1");
    expect(printed).toContain("groq key #1");
  });

  it("error messages carry no key material either", async () => {
    const pool = GroqKeyPool.fromEnv({ GROQ_API_KEYS: `${KEY_A},${KEY_B}` });
    const err = await pool.run(async () => { throw httpError(401); }).catch((e) => e);
    expect(err).toBeInstanceOf(GroqKeysDeadError);
    expect(String(err.message)).not.toContain(KEY_A.slice(0, 12));
    expect(String(err.stack ?? "")).not.toContain(KEY_A.slice(0, 12));
  });
});

describe("groq failure classification", () => {
  it("maps statuses the way rotation depends on", () => {
    expect(classifyGroqFailure(httpError(429, 1234))).toEqual({ kind: "rate_limited", retryAfterMs: 1234 });
    expect(classifyGroqFailure(httpError(401)).kind).toBe("auth");
    expect(classifyGroqFailure(httpError(403)).kind).toBe("auth");
    expect(classifyGroqFailure(httpError(500)).kind).toBe("transient");
    expect(classifyGroqFailure(httpError(502)).kind).toBe("transient");
    expect(classifyGroqFailure(httpError(422)).kind).toBe("fatal");
    expect(classifyGroqFailure(Object.assign(new Error("socket hang up"), { name: "AbortError" })).kind).toBe("transient");
    expect(classifyGroqFailure(new Error("fetch failed: ECONNRESET")).kind).toBe("transient");
    expect(classifyGroqFailure(new Error("something else entirely")).kind).toBe("fatal");
  });
});
