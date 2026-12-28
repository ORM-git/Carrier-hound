import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  BOARD_SEEN_STAMPED_CAP,
  addBoardSeenStamped,
  boardSeenPlanFor,
  boardSeenStampRecord,
  boardSeenStampedEntry,
  boardSeenStampedLine,
  runCoverageRecord,
} from "../../../scripts/ingest";

/**
 * Board-seen stamp reasons (28 Dec 2026).
 *
 * The pass already decided, per board, why it declined to write a liveness row: `judged`, `shield only`,
 * `complete and empty`, `read not provably whole (verdict)`, `listing was incomplete`, `no canonical source id`. The
 * flush used that reason to choose a path and then threw it away, so a board that stopped being shielded read exactly
 * like a board that stopped being read.
 *
 * These cells pin the four properties that make the reason useful, and one that keeps it honest:
 *   1. a stamped board lands on the run with its reason;
 *   2. a board declined for an incomplete listing lands with that reason, not with `judged`;
 *   3. the cap bounds the array and keeps the first entries;
 *   4. the artifact line says what the array holds, and says nothing when it holds nothing;
 *   5. with no reasons the run key is ABSENT, not empty - so "no reasons" can never be read as "no boards stamped".
 */

const check = (over: Record<string, unknown> = {}) =>
  ({ atsType: "greenhouse", target: "acme", sourceId: "src-1", returned: new Set(["a"]), ...over }) as any;

describe("board-seen stamp reasons", () => {
  it("a stamped board lands on the run with its reason", () => {
    const entry = boardSeenStampedEntry(check(), "judged");
    const list = addBoardSeenStamped(undefined, entry);
    expect(list).toEqual([{ source_key: "greenhouse:acme", type: "greenhouse", reason: "judged" }]);
  });

  it("a board declined for an incomplete listing lands with that reason, not with judged", () => {
    const plan = boardSeenPlanFor({ check: check({ skipReason: "incomplete" }), ids: [] } as any);
    expect(plan.write).toBe(false);
    expect(plan.reason).toBe("listing was incomplete");
    const list = addBoardSeenStamped(undefined, boardSeenStampedEntry(check({ skipReason: "incomplete" }), plan.reason));
    expect(list[0].reason).toBe("listing was incomplete");
    expect(list[0].reason).not.toBe("judged");
  });

  it("the cap holds, and keeps the first entries", () => {
    let list = addBoardSeenStamped(undefined, boardSeenStampedEntry(check({ target: "first" }), "judged"));
    for (let i = 0; i < BOARD_SEEN_STAMPED_CAP + 10; i++) {
      list = addBoardSeenStamped(list, boardSeenStampedEntry(check({ target: `board-${i}` }), "judged"));
    }
    expect(list.length).toBe(BOARD_SEEN_STAMPED_CAP);
    expect(list[0].source_key).toBe("greenhouse:first");
    // The overflow is dropped, not the head: the count in the artifact is what carries "there were more".
    expect(list[BOARD_SEEN_STAMPED_CAP - 1].source_key).toBe(`greenhouse:board-${BOARD_SEEN_STAMPED_CAP - 2}`);
  });

  it("the artifact line prints what the array holds, and nothing when it holds nothing", () => {
    const list = addBoardSeenStamped(undefined, boardSeenStampedEntry(check(), "judged"));
    const line = boardSeenStampedLine(list);
    expect(line).toContain("1 board(s) stamped per job");
    expect(boardSeenStampedLine([])).toBeNull();
    expect(boardSeenStampedLine(undefined)).toBeNull();
  });

  it("a shield outcome records nothing, and a stamp outcome records its reason", () => {
    const shield = boardSeenStampRecord(undefined, check(), { mode: "board", expired: 0, boardRows: 1 });
    expect(shield).toBeUndefined();
    const stamped = boardSeenStampRecord(undefined, check(), { mode: "stamp", reason: "expiry failed (timeout)" });
    expect(stamped).toEqual([{ source_key: "greenhouse:acme", type: "greenhouse", reason: "expiry failed (timeout)" }]);
  });

  // The flush is inline inside the run, and driving it would need a fake Supabase that answers every table the run
  // touches. What can be pinned is that both flush sites still call the recorder: remove either call and this reds,
  // which is the regression that matters (a board stamped and the reason dropped, silently, as before 28 Dec).
  it("both flush sites record the reason", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "scripts", "ingest.ts"), "utf8");
    const calls = source.match(/boardSeenStampRecord\(/g) ?? [];
    // One declaration plus one call per flush site: the ATS loop and the non-ATS pass.
    expect(calls.length).toBe(3);
  });

  it("with no reasons the run key is absent rather than empty", () => {
    const none = runCoverageRecord({ coverage: {}, sources: [] });
    expect("board_seen_stamped" in none).toBe(false);
    const some = runCoverageRecord({
      coverage: {},
      sources: [],
      boardSeenStamped: [boardSeenStampedEntry(check(), "judged")],
    });
    expect(some.board_seen_stamped).toEqual([{ source_key: "greenhouse:acme", type: "greenhouse", reason: "judged" }]);
  });
});
