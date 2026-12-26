/**
 * Row 272: a cursor that does not parse is answered as page 1, and the client must REPLACE the list rather than append.
 *
 * The server side is by design - a cursor minted before a deploy must not become an error page. The harm was that the
 * answer was indistinguishable from a real continuation, so a client that appended it showed the reader rows they
 * already had, under their own scroll, with nothing on the page saying the list had restarted.
 */
import { describe, expect, it } from "vitest";
import { nextPageRows } from "@/lib/jobs/pagination";

const row = (id: string) => ({ id });

describe("nextPageRows", () => {
  it("extends the list for an ordinary continuation", () => {
    expect(nextPageRows([row("a"), row("b")], [row("c"), row("b")], false).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("replaces the list when the answer says the cursor restarted", () => {
    // Page 1 again: the rows are the whole list, and the reader's previous rows are gone rather than repeated below them.
    expect(nextPageRows([row("a"), row("b"), row("c")], [row("a"), row("b")], true).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("still drops repeats inside the restarted page itself", () => {
    expect(nextPageRows([row("z")], [row("a"), row("a"), row("b")], true).map((r) => r.id)).toEqual(["a", "b"]);
  });
});
