/**
 * The timing header stays a signed-in surface, and the two facts a measurement actually needs ride it (27 Dec 2026).
 *
 * This file used to argue the opposite - that `x-cm-timing: full` should turn the marks on for any caller, because the
 * path with the measured cold-read 503s is an anonymous first read. That argument was already answered in the route on
 * 21 Dec: the marks name every phase and its duration, and publishing them on a public route to anyone who sends a
 * header is free reconnaissance. The cell that failed on this branch's first cut
 * (`route.test.ts:758`) is that decision, and it was right.
 *
 * What the measurement actually needed was smaller than opening the instrument:
 *
 *   - **the colo**, because a hop cost with no colo beside it is not a number anyone can act on - a probe from Portland
 *     measured per-hop costs that a reader in India never sees, and a night's analysis was nearly designed around the
 *     probe's own distance;
 *   - **the cheap read's `kind` and `rows`**, because `cheap;dur=273` reads the same whether the query was cut off at
 *     273 ms or answered with zero rows in 273 ms, and those are two different facts.
 *
 * Both ride the marks a signed-in caller already gets. The read we needed to diagnose was signed in, so nothing about
 * this needs to reach a guest - and a guest still gets the answer to "was it a timeout or an empty table" from the
 * reason name on the answer itself (`deadline-read-timeout` vs `deadline-empty`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const route = readFileSync(join(process.cwd(), "src/app/api/jobs/recommended/route.ts"), "utf8");

describe("the marks stay behind a confirmed identity", () => {
  it("reads the header, and turns the marks on only inside the identity branch", () => {
    // The 21 Dec decision, pinned so it cannot be opened again by a card that wants a number: the header is read up
    // front (so the deadline answer can carry what was collected), and `marks.on` is set from it only once the reader
    // is confirmed.
    expect(route).toMatch(/marks\.requested = \(req\.headers\.get\("x-cm-timing"\) \|\| ""\)\.trim\(\)\.toLowerCase\(\) === "full"/);
    const headerAt = route.indexOf('marks.requested = (req.headers.get("x-cm-timing")');
    const switchAt = route.indexOf("marks.on = marksRequested");
    expect(headerAt).toBeGreaterThan(-1);
    expect(switchAt).toBeGreaterThan(headerAt);
    // And there is no second assignment that would make the header alone enough for a guest.
    expect(route).not.toMatch(/marks\.on = marks\.requested/);
    expect(route).not.toMatch(/marks\.on = true/);
  });
});

describe("a timing header says where it was taken from", () => {
  it("carries the colo when the marks are on, and only then", () => {
    expect(route).toMatch(/const servedColo = String\(\(req as any\)\?\.cf\?\.colo \|\| ""\)\.trim\(\)/);
    expect(route).toMatch(/stageMarksOn && servedColo \? \[`colo;desc="\$\{servedColo\}"`\]/);
    expect(route).toMatch(/\.\.\.\(servedColo \? \[`colo;desc="\$\{servedColo\}"`\] : \[\]\)/);
  });
});

describe("a cheap read says which of the two facts it is", () => {
  it("carries kind and rows, the same pair the pool read carries", () => {
    // 27 Dec 2026: a signed-in read answered 503 with marks `pool;dur=1318` and `cheap;dur=273`. The cheap mark had no
    // desc, so it read the same whether the query was cut off at 273 ms or answered with zero rows in 273 ms. The pool
    // read already answers this with `poolshape;desc="rows=N,bytes=B,kind=timeout|ok"`; the cheap read now names the
    // same two facts on the timing path a signed-in caller receives.
    // 28 Dec 2026: `kind` and `rows` were still two facts a reader had to combine, and `kind=ok,rows=0` came out the
    // same for an answered-empty read and an errored one. The mark now names the state, and `kind`/`rows` stay beside it
    // so a mark recorded before this change still reads the way it did.
    expect(route).toMatch(/cheap;dur=\$\{Date\.now\(\) - cheapStart\};desc="state=\$\{cheapState\},kind=\$\{cheapOutcome\.kind\},rows=\$\{cheap\.length\}"/);
    // The first attempt's error gets its own mark, because a successful retry replaces the outcome `cheap` reports.
    expect(route).toMatch(/cheapfirst;dur=\$\{Date\.now\(\) - cheapStart\};desc="state=error"/);
    for (const state of ["answered-empty", "cut-off", "error", "answered", "no-row-list"]) {
      expect(route, `the cheap mark cannot say ${state}`).toContain(`"${state}"`);
    }
    expect(route).toMatch(/\$\{name\}shape;dur=\$\{Date\.now\(\) - shapeStart\};desc="rows=\$\{rows\},bytes=\$\{bytes\},kind=/);
  });
});
