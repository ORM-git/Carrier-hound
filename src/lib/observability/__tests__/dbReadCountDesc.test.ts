import { describe, expect, it } from "vitest";
import { appendServerTiming, dbReadCountDesc } from "@/lib/observability/serverTiming";

// The `db` mark's count is only worth reading if it means what it says: a zero would be a claim that the page read
// nothing, which a path that never reached the database cannot support.
describe("the db mark's read count", () => {
  it("carries the count when the route did read", () => {
    expect(dbReadCountDesc(1)).toBe("reads 1");
    expect(dbReadCountDesc(7)).toBe("reads 7");
  });

  it("says nothing when nothing was counted", () => {
    expect(dbReadCountDesc(0)).toBeUndefined();
    expect(dbReadCountDesc(undefined)).toBeUndefined();
    expect(dbReadCountDesc(null)).toBeUndefined();
    expect(dbReadCountDesc(Number.NaN)).toBeUndefined();
  });

  it("a mark with no description keeps its duration alone", () => {
    const res = new Response("{}");
    appendServerTiming(res, "db", 210, dbReadCountDesc(0));
    expect(res.headers.get("server-timing")).toBe("db;dur=210");
    // And the description reaches the wire as written: the sanitiser keeps letters, digits, space, dot, dash and underscore,
    // which is why the count is worded rather than written as `q=2` (an `=` was being dropped, so the header read `q2`).
    const counted = new Response("{}");
    appendServerTiming(counted, "db", 210, dbReadCountDesc(2));
    expect(counted.headers.get("server-timing")).toBe('db;dur=210;desc="reads 2"');
  });
});
