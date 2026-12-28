// Row 499 (29 Dec 2026): the stored-body read already has the ids in hand - the visit fetched them - and it paged them
// at a fixed 100 anyway, so a 400-row visit paid four round trips for a set it already held.
//
// The cell that matters is the COUNT of reads, not the rows returned: a row-count assertion goes green on the paging
// version it is meant to replace.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chunkStoredBodyIds, STORED_BODY_READ_MAX_IDS } from "../descriptionWrite";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);

/** The body of one top-level function in a script, so a cell can assert on the branch rather than on the whole file. */
function functionBody(source: string, name: string): string {
  const start = source.indexOf(`async function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`unterminated body for ${name}`);
}

describe("row 499: the stored-body read takes the whole id array", () => {
  it("250 ids are one read, not three", () => {
    // 250 is over the old fixed chunk of 100 and under the stated bound: one group, so one read.
    const groups = chunkStoredBodyIds(ids(250));
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(250);
  });

  it("an array over the stated bound is paged, and every id still arrives exactly once", () => {
    const many = ids(STORED_BODY_READ_MAX_IDS + 250);
    const groups = chunkStoredBodyIds(many);
    expect(groups).toHaveLength(2);
    const flat = groups.flat();
    expect(flat).toHaveLength(many.length);
    expect(new Set(flat).size).toBe(many.length);
    expect(flat).toEqual(many);
  });

  it("no ids is no read at all", () => {
    expect(chunkStoredBodyIds([])).toEqual([]);
  });

  it("the visit actually reads through this, one call per group, and keeps its failure behaviour", () => {
    // The decision lives in one place and the script is the caller, the same shape probeChoice.test.ts uses for the
    // probe. The loop must be the chunker's groups - a hand-rolled slice would pass the cells above and still page.
    const script = readFileSync(join(process.cwd(), "scripts/ingest.ts"), "utf8");
    expect(script).toContain("for (const slice of chunkStoredBodyIds(ids))");
    expect(script).not.toContain("i += STORED_BODY_READ_CHUNK");
    // A failed read still answers null, which the caller reads as "keep every stored body", never as "no body".
    //
    // Read the branch out of the function, not out of the file: `toContain("return null;")` against a several-thousand
    // line script was satisfied by any `return null;` anywhere, so the failure path this cell exists to pin could be
    // deleted and the cell stayed green. Scoped to readStoredBodies' own body, removing that return reds it.
    const readBody = functionBody(script, "readStoredBodies");
    // The branch itself: the first thing the error path returns is null. Not "contains return null" - the whole point
    // of this cell is that a null anywhere in the file used to satisfy it. If the return is deleted, the first return
    // after the error check becomes the function's trailing `return stored;` and this reds.
    const errorAt = readBody.indexOf("if (error)");
    expect(errorAt).toBeGreaterThan(-1);
    const firstReturnAfterError = readBody.slice(errorAt).match(/return\s+([A-Za-z]+)\s*;/);
    expect(firstReturnAfterError?.[1]).toBe("null");
  });
});
