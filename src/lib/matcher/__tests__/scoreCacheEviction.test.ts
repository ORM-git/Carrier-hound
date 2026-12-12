import { beforeEach, describe, expect, it, vi } from "vitest";
const mem = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => { mem.set(k, v); },
  removeItem: (k: string) => { mem.delete(k); },
  clear: () => mem.clear(),
});
import { evictStaleScores, matchScoreSnapshot, recallMatchScore, rememberMatchScores } from "@/lib/matcher/scoreCache";
import { MATCH_SCORE_VERSION } from "@/lib/matcher/scoring";

const KEY = "cm_match_scores";
const cand = { confirmedAt: "2026-12-01T00:00:00Z", skills: ["React"], headline: "Frontend" };
const job = (id: string, rev: string) => ({ id, scoreRevision: rev });

describe("stale score entries are evicted, not left to rot (owner, 12 Dec)", () => {
  beforeEach(() => mem.clear());

  it("drops entries from an older scoring version and keeps the current one", () => {
    mem.set(KEY, JSON.stringify({ snap: "old", scores: {
      [`a|${MATCH_SCORE_VERSION - 1}.p.aaaa`]: 50,
      [`b|${MATCH_SCORE_VERSION - 1}.f.bbbb`]: 50,
      [`c|${MATCH_SCORE_VERSION}.f.cccc`]: 61,
    } }));
    evictStaleScores();
    const left = JSON.parse(mem.get(KEY)!).scores;
    expect(Object.keys(left)).toEqual([`c|${MATCH_SCORE_VERSION}.f.cccc`]);
  });

  it("removes the key entirely when nothing current is left", () => {
    mem.set(KEY, JSON.stringify({ snap: "old", scores: { "a|3.p.aaaa": 50 } }));
    evictStaleScores();
    expect(mem.has(KEY)).toBe(false);
  });

  it("a snapshot change drops every entry, so another profile's numbers can never be recalled", () => {
    const snapA = matchScoreSnapshot(cand, "p1")!;
    rememberMatchScores(snapA, [{ ...job("j1", `${MATCH_SCORE_VERSION}.f.r1`), matchScore: 88 }]);
    expect(recallMatchScore(snapA, job("j1", `${MATCH_SCORE_VERSION}.f.r1`))).toBe(88);
    const snapB = matchScoreSnapshot({ ...cand, headline: "Backend" }, "p1")!;
    expect(snapB).not.toBe(snapA);
    expect(recallMatchScore(snapB, job("j1", `${MATCH_SCORE_VERSION}.f.r1`))).toBeNull();
    expect(mem.has(KEY)).toBe(false);
  });

  it("the old floor cannot survive a version bump", () => {
    mem.set(KEY, JSON.stringify({ snap: "x", scores: { "a|3.p.aaaa": 50, "b|3.p.bbbb": 50 } }));
    evictStaleScores();
    expect(mem.has(KEY)).toBe(false);
  });
});
