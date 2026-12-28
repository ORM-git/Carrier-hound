import { describe, expect, it } from "vitest";
import { DEMO_DUMMY_SCORES, demoDummyScore } from "@/lib/demo/demoScore";
import { mintDemoSession, verifyDemoSession } from "@/lib/demo/demoSession";

// Owner, 16 Dec 2026: "demo demo ka score jo hoga wo dummy rakhna". These tests pin the two properties that make a
// dummy score a dummy rather than a computation: it cannot vary with the row, and the token that carries it says so.
describe("the demo's dummy score", () => {
  it("is a constant ladder, not a function of anything about the job", () => {
    // One value per id a guest page can hold, so a full page still reads as a ladder rather than as one number
    // repeated from row ten.
    expect([...DEMO_DUMMY_SCORES]).toHaveLength(30);
    // Owner, 28 Dec 2026: "Preview score should be 95 92 89 84 ese doo" - his four numbers head the ladder.
    expect([...DEMO_DUMMY_SCORES].slice(0, 10)).toEqual([95, 92, 89, 84, 81, 78, 74, 71, 69, 66]);
    expect(new Set(DEMO_DUMMY_SCORES).size).toBe(30);
    for (let i = 1; i < DEMO_DUMMY_SCORES.length; i += 1) {
      expect(DEMO_DUMMY_SCORES[i]).toBeLessThan(DEMO_DUMMY_SCORES[i - 1]);
    }
    expect(demoDummyScore(0)).toBe(95);
    expect(demoDummyScore(9)).toBe(66);
    expect(demoDummyScore(29)).toBe(DEMO_DUMMY_SCORES[29]);
  });

  it("gives the same number for the same position on every call", () => {
    for (let i = 0; i < DEMO_DUMMY_SCORES.length; i += 1) {
      expect(demoDummyScore(i)).toBe(demoDummyScore(i));
    }
  });

  it("never invents a value past the end of the ladder, and survives a nonsense index", () => {
    const last = DEMO_DUMMY_SCORES[DEMO_DUMMY_SCORES.length - 1];
    expect(demoDummyScore(99)).toBe(last);
    expect(demoDummyScore(-1)).toBe(last);
    expect(demoDummyScore(Number.NaN)).toBe(last);
    expect(demoDummyScore(2.7)).toBe(89);
  });
});

describe("the score mode travels in the signed token", () => {
  const secret = "test-secret-for-demo-session";
  const ids = ["a", "b", "c"];

  it("round-trips a dummy tour", async () => {
    const token = await mintDemoSession({ ids, category: "", secret, scoreMode: "dummy" });
    const session = await verifyDemoSession(token, { secret });
    expect(session?.scoreMode).toBe("dummy");
  });

  it("round-trips a real tour", async () => {
    const token = await mintDemoSession({ ids, category: "", secret, scoreMode: "real" });
    const session = await verifyDemoSession(token, { secret });
    expect(session?.scoreMode).toBe("real");
  });

  it("reads an older token that never named a mode as dummy, never as real", async () => {
    // The token minted before 16 Dec carries no mode. It must not be allowed to print a sample-profile number as the
    // reader's own score for the fifteen minutes it has left.
    const token = await mintDemoSession({ ids, category: "", secret });
    const session = await verifyDemoSession(token, { secret });
    expect(session?.scoreMode).toBe("dummy");
  });

  it("refuses a token whose mode is something else", async () => {
    const token = await mintDemoSession({ ids, category: "", secret, scoreMode: "dummy" });
    const [body, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ v: 1, c: "", i: ids, e: Date.now() + 60000, s: "real" }))
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(await verifyDemoSession(`${forged}.${signature}`, { secret })).toBeNull();
    expect(await verifyDemoSession(`${body}.${signature}`, { secret })).not.toBeNull();
  });
});
