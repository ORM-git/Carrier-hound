/**
 * The ranked cursor carries the served names (29 Dec 2026), and this is what says so.
 *
 * Why it exists: a live signed-in walk found 18 repeats, every one of them a row a RANKED page had shown and a TAIL page
 * showed again - never tail to tail. The tail's exclusion set was the page in hand plus whatever the tail cursor
 * carried, and during the ranked region the reader holds a ranked cursor, which carried no names at all. So the names
 * were built on every page and thrown away at the mint, and the tail was told nothing about the pages before it.
 *
 * Two things have to stay true, and both are tested here because both are one tidy-up away from breaking:
 *   - a cursor already in a reader's tab still pages: the five-field `r1|` shape parses, and a signed `r1|` still
 *     verifies. A reader mid-scroll must not get an error when this deploys.
 *   - the names survive the round trip and reach the tail's exclusion set, so a hand-off cannot re-serve a ranked row.
 *
 * Offline only: no database, no network.
 */
import { describe, expect, it } from "vitest";
import {
  encodeRankedFeedCursor,
  parseRankedFeedCursor,
  poolFingerprint,
  type RankedFeedCursor,
} from "../rankedFeedCursor";
import { readRankedFeedCursor, servedKey, servedNames, signRankedFeedCursor } from "../feedTailCursorSigning";
import { FEED_TAIL_SERVED_MAX } from "../feedTailCursor";

const SECRET = "test-secret";
const position: RankedFeedCursor = {
  off: 50,
  pool: "0a1b2c3d",
  at: "2026-12-29T12:00:00+00:00",
  id: "11111111-2222-4333-8444-555555555555",
};

/**
 * The signing algorithm this module used before the ranked cursor carried names, reproduced here so the test can mint a
 * cursor the way the OLD code did. If the module's derivation ever changes, this test is the one that says an old tab
 * stopped paging - which is the whole point of it.
 */
async function legacySignature(body: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(`cm-feed-tail-cursor-v1:${secret}`));
  const key = await crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body))).slice(0, 16);
  let binary = "";
  for (const b of sig) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `0000000${i % 10}-0000-4000-8000-00000000000${i % 10}` }));

describe("a ranked cursor already in a tab still pages", () => {
  it("parses the five-field r1 shape minted before this change", () => {
    const legacy = `r1|${position.off}|${position.pool}|${position.at}|${position.id}`;
    expect(parseRankedFeedCursor(legacy)).toEqual({ ...position, served: undefined });
  });

  it("still verifies a signed r1 cursor minted before this change", async () => {
    const legacyBody = `r1|${position.off}|${position.pool}|${position.at}|${position.id}`;
    const sig = await legacySignature(legacyBody, SECRET);
    // The shape an older tab holds: five fields, one signature, no names. It has to page, not error.
    expect(await readRankedFeedCursor(`${legacyBody}|${sig}`, SECRET)).toEqual({ ...position, served: undefined });
    // And the same body with a signature from another secret is not a cursor.
    expect(await readRankedFeedCursor(`${legacyBody}|${sig}`, "another-secret")).toBeNull();
  });

  it("degrades a cursor it cannot read to null, never to a throw", async () => {
    for (const bad of ["", "r1", "r9|1|0a1b2c3d||" + position.id]) {
      expect(await readRankedFeedCursor(bad, SECRET)).toBeNull();
      expect(parseRankedFeedCursor(bad)).toBeNull();
    }
    // A malformed NAMES field is not a malformed cursor: the position is still good, so the reader keeps their place and
    // only the exclusion is lost. Rejecting it would turn a names bug into an error page mid-scroll.
    const withJunkNames = `r2|1|0a1b2c3d||${position.id}|zz`;
    expect(parseRankedFeedCursor(withJunkNames)).toEqual({ off: 1, pool: "0a1b2c3d", at: null, id: position.id, served: [] });
  });
});

describe("the names ride the ranked cursor", () => {
  it("round-trips the names through encode and parse", () => {
    const served = servedNames(undefined, rows(25));
    const encoded = encodeRankedFeedCursor({ ...position, served });
    expect(encoded.startsWith("r2|")).toBe(true);
    expect(parseRankedFeedCursor(encoded)).toEqual({ ...position, served });
  });

  it("signs and verifies the names with the same secret as everything else", async () => {
    const served = servedNames(undefined, rows(3));
    const signed = await signRankedFeedCursor({ ...position, served }, SECRET);
    expect(await readRankedFeedCursor(signed, SECRET)).toEqual({ ...position, served });
    expect(await readRankedFeedCursor(signed, "another-secret")).toBeNull();
  });

  it("keeps the NEWEST names when the cap bites, because those are the ones the hand-off re-serves", () => {
    const older = Array.from({ length: FEED_TAIL_SERVED_MAX }, (_, i) => servedKey(`old-${i}`));
    // RAW ids, not names. The first cut of this cell passed `servedKey(...)` strings as `{ id }`, so servedNames hashed
    // the hash and none of the expected names could appear - the cell was red on the correct code (runner, 30 Dec).
    const newestIds = Array.from({ length: 25 }, (_, i) => `new-${i}`);
    const newest = newestIds.map((id) => servedKey(id));
    const kept = servedNames(older, newestIds.map((id) => ({ id })));
    expect(kept.length).toBe(FEED_TAIL_SERVED_MAX);
    for (const name of newest) expect(kept).toContain(name);
    expect(kept).not.toContain(older[0]);
  });

  it("caps the names the same way the tail cursor does", () => {
    const many = Array.from({ length: FEED_TAIL_SERVED_MAX + 50 }, (_, i) => poolFingerprint([{ id: `row-${i}` }]));
    const parsed = parseRankedFeedCursor(encodeRankedFeedCursor({ ...position, served: many }));
    expect(parsed?.served?.length).toBe(FEED_TAIL_SERVED_MAX);
  });

  it("keeps the position and drops only the names when the names segment is not ours", () => {
    const encoded = encodeRankedFeedCursor({ ...position, served: servedNames(undefined, rows(2)) });
    const parts = encoded.split("|");
    parts[5] = "not-hex";
    expect(parseRankedFeedCursor(parts.join("|"))).toEqual({ ...position, served: [] });
  });
});

describe("a hand-off cannot re-serve a ranked row", () => {
  it("a row named by the ranked cursor is in the set the tail excludes", () => {
    const shown = rows(25);
    const ranked = parseRankedFeedCursor(encodeRankedFeedCursor({ ...position, served: servedNames(undefined, shown) }))!;
    // This is the route's own expression: both cursors' names, then the tail drops anything in that set.
    const servedBelow = new Set<string>([...(ranked.served ?? [])]);
    const tailRows = [...shown.slice(0, 5), { id: "99999999-9999-4999-8999-999999999999" }];
    const kept = tailRows.filter((j) => !servedBelow.has(servedKey(j.id)));
    expect(kept.map((j) => j.id)).toEqual(["99999999-9999-4999-8999-999999999999"]);
  });
});
