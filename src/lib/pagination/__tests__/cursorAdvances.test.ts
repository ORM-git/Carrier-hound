import { describe, it, expect } from "vitest";
import { cursorAdvances, encodeFeedTailCursor, parseFeedTailCursor, rungAnchorAdvances } from "../feedTailCursor";
import { signFeedTailCursor, readFeedTailCursor } from "../feedTailCursorSigning";

// Owner, 15 Dec: a page never hands back a cursor that does not move. Measured live on an exhausted filter set: pages
// two to four served 0 new rows while hasNextPage stayed true and the cursors alternated. The walk is a keyset walk, so
// "forward" means strictly older, or the same timestamp with a smaller id; the null-posted segment walks by id alone.
describe("cursorAdvances", () => {
  const at = "2026-12-01T00:00:00.000Z";
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  it("advances strictly downward by timestamp, then by id within one timestamp", () => {
    expect(cursorAdvances({ at, id: id(5) }, { at: "2026-11-30T00:00:00.000Z", id: id(9) })).toBe(true);
    expect(cursorAdvances({ at, id: id(5) }, { at, id: id(4) })).toBe(true);
    expect(cursorAdvances({ at, id: id(5) }, { at, id: id(6) })).toBe(false);
    expect(cursorAdvances({ at, id: id(5) }, { at, id: id(5) })).toBe(false);
    expect(cursorAdvances({ at, id: id(5) }, { at: "2026-12-02T00:00:00.000Z", id: id(1) })).toBe(false);
  });
  it("treats the null-posted segment as its own walk by id, and never walks back into dated rows", () => {
    expect(cursorAdvances({ at: null, id: id(5) }, { at: null, id: id(4) })).toBe(true);
    expect(cursorAdvances({ at: null, id: id(5) }, { at: null, id: id(5) })).toBe(false);
    expect(cursorAdvances({ at: null, id: id(5) }, { at, id: id(1) })).toBe(false);
    expect(cursorAdvances({ at, id: id(5) }, { at: null, id: id(1) })).toBe(true);
  });
});

describe("the cursor carries the rung the batch is walking", () => {
  const base = { at: "2026-12-15T00:00:00+00:00", id: "0039ac68-81a5-433a-84f3-7ea8911f11e3" };
  it("round-trips a rung, and a strict batch keeps the three-part shape it always had", () => {
    expect(encodeFeedTailCursor(base)).toBe(`t1|${base.at}|${base.id}`);
    expect(parseFeedTailCursor(encodeFeedTailCursor(base))).toEqual(base);
    const withRung = { ...base, rung: "job_type" };
    expect(parseFeedTailCursor(encodeFeedTailCursor(withRung))).toEqual(withRung);
  });
  it("reads a cursor written before rungs existed as strict, not as invalid", () => {
    expect(parseFeedTailCursor(`t1|${base.at}|${base.id}`)).toEqual(base);
  });
  it("refuses a rung it did not write, and refuses a cursor nobody signed", async () => {
    expect(parseFeedTailCursor(`t1|${base.at}|${base.id}|Not A Rung`)).toBeNull();
    // A fifth segment is a signature now. Parsing still reads the position - a caller may inspect a cursor it holds - but
    // trusting it needs the secret, and every failure is the same answer: null, which the route treats as "no cursor".
    const secret = "test-secret";
    const signed = await signFeedTailCursor({ ...base, rung: "job_type" }, secret);
    expect((await readFeedTailCursor(signed, secret))?.rung).toBe("job_type");
    // Edited rung, unsigned, wrong secret and a truncated signature are all "no cursor".
    expect(await readFeedTailCursor(signed.replace("|job_type|", "|role|"), secret)).toBeNull();
    expect(await readFeedTailCursor(encodeFeedTailCursor({ ...base, rung: "job_type" }), secret)).toBeNull();
    expect(await readFeedTailCursor(signed, "other-secret")).toBeNull();
    expect(await readFeedTailCursor(signed.slice(0, -1), secret)).toBeNull();
    // A strict cursor is signed too (owner, 15 Dec): every cursor this route issues carries a signature, so an unsigned
    // one is a legacy or foreign cursor and reads as no cursor - the strict first page, never an error.
    expect(await readFeedTailCursor(encodeFeedTailCursor({ ...base }), secret)).toBeNull();
    expect(await readFeedTailCursor(`t1|${base.at}|${base.id}`, secret)).toBeNull();
  });
  it("signs a strict batch with an empty rung segment and reads it back as strict", async () => {
    const secret = "test-secret";
    const signed = await signFeedTailCursor({ ...base }, secret);
    expect(signed.split("|")).toHaveLength(5);
    expect(signed.split("|")[3]).toBe("");
    expect(await readFeedTailCursor(signed, secret)).toEqual(base);
    expect(await readFeedTailCursor(signed.replace(/^t1\|/, "t2|"), secret)).toBeNull();
  });
  it("still advances on the same keyset, rung or no rung", () => {
    const from = { at: base.at, id: base.id, rung: "job_type" };
    const older = { at: "2026-12-14T00:00:00+00:00", id: base.id, rung: "job_type" };
    expect(cursorAdvances(from, older)).toBe(true);
    expect(cursorAdvances(older, from)).toBe(false);
  });
});

// Owner, 16 Dec, via main: a rung is its own list, so it carries its own position. It rides inside the rung segment
// after a "~", which keeps the field count at four before the signature - every cursor already in flight still parses
// and verifies, and no anchor means "start this rung at its top".
describe("the rung's own anchor rides in the rung segment", () => {
  const base = { at: "2026-12-15T00:00:00+00:00", id: "0039ac68-81a5-433a-84f3-7ea8911f11e3" };
  const anchor = { at: "2026-12-10T04:05:06+00:00", id: "0039ac68-81a5-433a-84f3-7ea8911f99aa" };

  it("round-trips the rung's anchor without adding a field", () => {
    const c = { ...base, rung: "category", rungAnchor: anchor };
    const encoded = encodeFeedTailCursor(c);
    expect(encoded.split("|")).toHaveLength(4);
    expect(encoded.split("|")[3]).toBe(`category~${anchor.at}~${anchor.id}`);
    expect(parseFeedTailCursor(encoded)).toEqual(c);
  });

  it("reads a rung with no anchor as the top of that rung, which is what every older cursor means", () => {
    expect(parseFeedTailCursor(`t1|${base.at}|${base.id}|category`)).toEqual({ ...base, rung: "category" });
    // A null-posted anchor is a real position: the rung is walking its undated segment by id.
    const nullAt = { ...base, rung: "category", rungAnchor: { at: null, id: anchor.id } };
    expect(parseFeedTailCursor(encodeFeedTailCursor(nullAt))).toEqual(nullAt);
  });

  it("refuses a half-written anchor rather than guessing a position", () => {
    // One separator is a name plus half an anchor; an anchor with no rung; an anchor id that is not a row id.
    expect(parseFeedTailCursor(`t1|${base.at}|${base.id}|category~${anchor.at}`)).toBeNull();
    expect(parseFeedTailCursor(`t1|${base.at}|${base.id}|~${anchor.at}~${anchor.id}`)).toBeNull();
    expect(parseFeedTailCursor(`t1|${base.at}|${base.id}|category~${anchor.at}~not-a-uuid`)).toBeNull();
    expect(parseFeedTailCursor(`t1|${base.at}|${base.id}|category~not-a-time~${anchor.id}`)).toBeNull();
  });

  it("signs the rung's anchor, so an edited anchor is no cursor at all", async () => {
    const secret = "test-secret";
    const signed = await signFeedTailCursor({ ...base, rung: "category", rungAnchor: anchor }, secret);
    expect(signed.split("|")).toHaveLength(5);
    expect(await readFeedTailCursor(signed, secret)).toEqual({ ...base, rung: "category", rungAnchor: anchor });
    const edited = signed.replace(anchor.id, "0039ac68-81a5-433a-84f3-7ea8911f0000");
    expect(await readFeedTailCursor(edited, secret)).toBeNull();
    // A cursor minted before this change (a rung, no anchor) still verifies: the segment is a name and nothing else.
    const legacy = await signFeedTailCursor({ ...base, rung: "category" }, secret);
    expect(await readFeedTailCursor(legacy, secret)).toEqual({ ...base, rung: "category" });
  });

  it("advances a rung's own walk downward, and any row from the rung's top is an advance", () => {
    expect(rungAnchorAdvances(null, anchor)).toBe(true);
    expect(rungAnchorAdvances(anchor, { at: "2026-12-09T00:00:00+00:00", id: anchor.id })).toBe(true);
    expect(rungAnchorAdvances(anchor, { at: anchor.at, id: "0039ac68-81a5-433a-84f3-7ea8911f0000" })).toBe(true);
    expect(rungAnchorAdvances(anchor, anchor)).toBe(false);
    expect(rungAnchorAdvances(anchor, { at: "2026-12-11T00:00:00+00:00", id: anchor.id })).toBe(false);
    // A rung that finished has no anchor: that is not an advance within the rung, it is the next rung's turn.
    expect(rungAnchorAdvances(anchor, null)).toBe(false);
  });
});
