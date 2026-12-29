import { describe, expect, it } from "vitest";
import { FEED_TAIL_HELD_MAX, FEED_TAIL_SERVED_MAX, parseFeedTailCursor } from "@/lib/pagination/feedTailCursor";
import { readFeedTailCursor, servedKey, signFeedTailCursor } from "@/lib/pagination/feedTailCursorSigning";

const at = "2026-12-20T10:00:00Z";
const id = "00000000-0000-4000-8000-000000000001";
const names = (n: number) => Array.from({ length: n }, (_, i) => servedKey(`row-${i}`));

describe("row 271: the cursor names the rows the company limit held back", () => {
  it("carries them, with and without served names, and the signature covers them", async () => {
    for (const c of [{ at, id, held: names(3) }, { at, id, served: names(2), held: names(FEED_TAIL_HELD_MAX) }]) {
      const raw = await signFeedTailCursor(c, "secret");
      expect(await readFeedTailCursor(raw, "secret")).toEqual(c);
      expect(await readFeedTailCursor(raw.replace(c.held[0], "00000000"), "secret")).toBeNull();
    }
  });

  it("the largest cursor the route can mint round-trips: 200 held names and 100 served ones on the longest position", async () => {
    // A cursor that hands on a rung carries no held names (route.ts), so nothing longer than this is ever minted.
    const all = names(FEED_TAIL_SERVED_MAX + FEED_TAIL_HELD_MAX);
    const c = { at: "2026-12-20T10:00:00.123456+00:00", id, served: all.slice(0, FEED_TAIL_SERVED_MAX), held: all.slice(FEED_TAIL_SERVED_MAX) };
    expect([c.held.length, c.held.every((n) => n.length === 8)]).toEqual([FEED_TAIL_HELD_MAX, true]);
    const raw = await signFeedTailCursor(c, "secret");
    // 98 characters of position and signature, plus 8 per name. It was 2,498 at 300 names; the ceiling moved to 700
    // names on 30 Dec 2026 because the repeats measured 73 to 207 rows behind their first service, and the measured
    // query-string limit on the deployment is between 64,000 and 66,000 bytes - 5,698 is far under it.
    expect(raw.length).toBe(98 + (FEED_TAIL_SERVED_MAX + FEED_TAIL_HELD_MAX) * 8);
    expect(parseFeedTailCursor(raw)).toEqual(c);
    expect(await readFeedTailCursor(raw, "secret")).toEqual(c);
    // The last held name is under the signature too, and one name over the limit is no cursor.
    expect(await readFeedTailCursor(raw.replace(c.held[FEED_TAIL_HELD_MAX - 1], "00000000"), "secret")).toBeNull();
    expect(await readFeedTailCursor(await signFeedTailCursor({ ...c, held: [...c.held, servedKey("one-more")] }, "secret"), "secret")).toBeNull();
  });

  it("writes and reads every older cursor as before", async () => {
    expect(await signFeedTailCursor({ at, id }, null)).toBe(`t1|${at}|${id}|`);
    expect(await signFeedTailCursor({ at, id, held: [] }, null)).toBe(`t1|${at}|${id}|`);
    const served = names(2);
    expect((await signFeedTailCursor({ at, id, served }, null)).endsWith(`|${served.join("")}`)).toBe(true);
    for (const bad of ["", "-", "xyz", `${served[0]}-`, `-${served[0].slice(1)}`]) expect(parseFeedTailCursor(`t1|${at}|${id}||${bad}|sig`)).toBeNull();
  });
});
