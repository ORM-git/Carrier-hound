import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// #1595: the pool reads asked for "the first N rows" with .range(0, N-1). supabase-js turns .range() into a Range
// header on the wire, and a proxy or cache in front of the API that honours Range semantics answers 206 Partial
// Content with a Content-Range header - a truncated body that still renders as a short, valid list. The app never
// asked for partial content: it wanted N rows, so it says .limit(N) and leaves Range out of the request entirely.
//
// Source-level on purpose: the five pool reads sit behind candidate profiles, saved categories and feed tails, and a
// behavioural test would have to reconstruct each of those to reach them. What must never come back is the call
// shape itself, and that is what this pins.

describe("pool reads ask for N rows, not a Range", () => {
  const source = readFileSync(path.join(process.cwd(), "src/lib/jobs/service.ts"), "utf8");

  it("sends no range(0, ...) anywhere in the jobs service", () => {
    const offenders = source
      .split("\n")
      .map((line, i) => ({ line: line.trim(), i: i + 1 }))
      .filter(({ line }) => /\.range\(0,/.test(line));
    expect(offenders).toEqual([]);
  });

  it("still asks for the pools by size", () => {
    expect(source).toContain(".limit(CLIENT_MATCH_POOL)");
    expect(source).toContain(".limit(poolLimit)");
    expect(source).toContain(".limit(ask)");
  });
});
