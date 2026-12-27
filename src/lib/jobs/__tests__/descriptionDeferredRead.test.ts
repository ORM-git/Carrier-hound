/**
 * The label without the body (27 Dec 2026).
 *
 * The feed read the posting body of every row it served in order to say one thing per card: body or snippet. That is
 * the read that scales with the page - 50 rows meant 50 bodies - and it is the one that turns into a 503 on a slow
 * hop. `description_chars` answers the same question with an integer per row.
 *
 * Two things can go wrong here and they fail differently, so each has a cell:
 *
 *   1. The deferred path reads the body anyway. It would be correct and pointless: every cell about states passes, and
 *      the page is as slow as before. The cells below assert the SELECT that was issued, not only the answer.
 *   2. The deferred path changes the label. `complete`, `snippet` and `empty` are what the reader is told about a
 *      posting they may pay for, so the parity cell runs both reads on one fixture and compares the states.
 *
 * The fallback is pinned too: a row whose length was never measured is a row the backfill has not reached, and the
 * honest answer for it is the body, not a guess. The counts exist so a page that fell back on all fifty rows cannot be
 * read as a fast page - that is the failure mode of a green workflow that queues nothing.
 */
import { describe, expect, it } from "vitest";

import {
  DESCRIPTION_SNIPPET_FLOOR,
  hydrateScoreInputRow,
  readDeferredDescriptions,
  readStoredDescriptions,
} from "../descriptionRead";

type Select = { table: string; cols: string };

/**
 * A client that records which SELECTs were issued and answers from the fixture. The two reads ask different columns of
 * the same table, so the column list is what decides which answer a call gets - the same discriminator production uses.
 */
function fakeClient(input: {
  chars?: Array<{ job_id: string; description_chars: number | null }>;
  charsError?: unknown;
  text?: Array<{ job_id: string; description_text: string }>;
  textError?: unknown;
}) {
  const selects: Select[] = [];
  const client = {
    from(table: string) {
      return {
        select(cols: string) {
          selects.push({ table, cols });
          const deferred = cols.includes("description_chars");
          const rows = deferred ? input.chars : input.text;
          const error = deferred ? (input.charsError ?? null) : (input.textError ?? null);
          return {
            in: (_col: string, ids: string[]) =>
              Promise.resolve({
                data: rows ? rows.filter((r: any) => ids.includes(String(r.job_id))) : rows,
                error,
              }),
          };
        },
      };
    },
  };
  return { client, selects };
}

const textOfLength = (n: number) => "x".repeat(n);

describe("the deferred description read", () => {
  it("answers the label from a measured length and never asks for the body", async () => {
    const { client, selects } = fakeClient({
      chars: [
        { job_id: "short", description_chars: DESCRIPTION_SNIPPET_FLOOR - 1 },
        { job_id: "full", description_chars: DESCRIPTION_SNIPPET_FLOOR },
        { job_id: "none", description_chars: 0 },
      ],
      // Present so that a read of the body would have something to answer with: if the deferred path fell back, the
      // states below would still be right and only the SELECT record would show it.
      text: [
        { job_id: "short", description_text: textOfLength(DESCRIPTION_SNIPPET_FLOOR - 1) },
        { job_id: "full", description_text: textOfLength(DESCRIPTION_SNIPPET_FLOOR) },
      ],
    });

    const result = await readDeferredDescriptions(client, ["short", "full", "none"]);

    expect(selects.map((s) => s.cols)).toEqual(["job_id, description_chars"]);
    expect(result.fromColumn).toBe(3);
    expect(result.fromText).toBe(0);

    const states = ["short", "full", "none"].map((id) => {
      const row: { description?: unknown; descriptionState?: unknown } = { description: "" };
      hydrateScoreInputRow(row, result.map.get(id));
      return row.descriptionState;
    });
    expect(states).toEqual(["snippet", "complete", "empty"]);
    // The body is not on the row: the page defers it to the click.
    const row: { description?: unknown; descriptionState?: unknown } = { description: "" };
    hydrateScoreInputRow(row, result.map.get("full"));
    expect(row.description).toBe("");
  });

  it("gives the same label as the body read on the same fixture", async () => {
    const lengths = [0, 1, DESCRIPTION_SNIPPET_FLOOR - 1, DESCRIPTION_SNIPPET_FLOOR, DESCRIPTION_SNIPPET_FLOOR + 5000];
    const ids = lengths.map((_, i) => `job-${i}`);
    const deferred = await readDeferredDescriptions(
      fakeClient({ chars: ids.map((job_id, i) => ({ job_id, description_chars: lengths[i] })) }).client,
      ids
    );
    const bodies = await readStoredDescriptions(
      fakeClient({ text: ids.map((job_id, i) => ({ job_id, description_text: textOfLength(lengths[i]) })) }).client,
      ids
    );

    const stateOf = (map: Map<string, any>, id: string) => {
      const row: { description?: unknown; descriptionState?: unknown } = { description: "" };
      hydrateScoreInputRow(row, map.get(id));
      return row.descriptionState;
    };
    expect(ids.map((id) => stateOf(deferred.map, id))).toEqual(ids.map((id) => stateOf(bodies, id)));
  });

  it("reads the body for a row whose length was never measured, and counts it", async () => {
    const { client, selects } = fakeClient({
      chars: [
        { job_id: "measured", description_chars: DESCRIPTION_SNIPPET_FLOOR },
        { job_id: "unmeasured", description_chars: null },
      ],
      text: [{ job_id: "unmeasured", description_text: textOfLength(DESCRIPTION_SNIPPET_FLOOR - 10) }],
    });

    const result = await readDeferredDescriptions(client, ["measured", "unmeasured", "absent"]);

    expect(selects.map((s) => s.cols)).toEqual(["job_id, description_chars", "job_id, description_text"]);
    expect(result.fromColumn).toBe(1);
    expect(result.fromText).toBe(1);

    const measured: any = { description: "" };
    hydrateScoreInputRow(measured, result.map.get("measured"));
    expect(measured.descriptionState).toBe("complete");
    expect(measured.description).toBe("");

    const unmeasured: any = { description: "" };
    hydrateScoreInputRow(unmeasured, result.map.get("unmeasured"));
    expect(unmeasured.descriptionState).toBe("snippet");
    expect(unmeasured.description).toBe(textOfLength(DESCRIPTION_SNIPPET_FLOOR - 10));

    // No row at all is a successful read that found nothing, not a fallback.
    const absent: any = { description: "" };
    hydrateScoreInputRow(absent, result.map.get("absent"));
    expect(absent.descriptionState).toBe("empty");
  });

  it("falls back to the body for every id when the length read fails, rather than labelling the page unavailable", async () => {
    const { client, selects } = fakeClient({
      charsError: { message: "column description_chars does not exist" },
      text: [{ job_id: "a", description_text: textOfLength(DESCRIPTION_SNIPPET_FLOOR) }],
    });

    const result = await readDeferredDescriptions(client, ["a", "b"]);

    expect(selects.map((s) => s.cols)).toEqual(["job_id, description_chars", "job_id, description_text"]);
    expect(result.fromColumn).toBe(0);
    expect(result.fromText).toBe(2);
    const a: any = { description: "" };
    hydrateScoreInputRow(a, result.map.get("a"));
    expect(a.descriptionState).toBe("complete");
    const b: any = { description: "" };
    hydrateScoreInputRow(b, result.map.get("b"));
    expect(b.descriptionState).toBe("empty");
  });

  it("still prefers the row's own column over anything the deferred read found", async () => {
    const { client } = fakeClient({ chars: [{ job_id: "job", description_chars: 10_000 }] });
    const result = await readDeferredDescriptions(client, ["job"]);

    const row: any = { description: textOfLength(DESCRIPTION_SNIPPET_FLOOR - 1) };
    hydrateScoreInputRow(row, result.map.get("job"));
    expect(row.descriptionState).toBe("snippet");
    expect(row.description).toBe(textOfLength(DESCRIPTION_SNIPPET_FLOOR - 1));
  });
});

describe("the unit the length is counted in", () => {
  it("counts UTF-16 code units, so an emoji body is not half its real length", async () => {
    // 250 emoji: 500 UTF-16 code units (what String.length and `description_chars` use) and 250 code points (what
    // PostgreSQL length() would say). At the 400 floor those two answers disagree about the label, so this fixture is
    // the one that pins the unit. If the stamp or the comparison ever moves to code points, this cell reads `snippet`
    // where the text path reads `complete`.
    const emoji = "\u{1F600}".repeat(250);
    expect(emoji.length).toBe(500);
    expect(Array.from(emoji).length).toBe(250);

    const deferred = await readDeferredDescriptions(
      fakeClient({ chars: [{ job_id: "emoji", description_chars: emoji.length }] }).client,
      ["emoji"]
    );
    const bodies = await readStoredDescriptions(
      fakeClient({ text: [{ job_id: "emoji", description_text: emoji }] }).client,
      ["emoji"]
    );
    const stateOf = (map: Map<string, any>) => {
      const row: any = { description: "" };
      hydrateScoreInputRow(row, map.get("emoji"));
      return row.descriptionState;
    };
    expect(stateOf(deferred.map)).toBe("complete");
    expect(stateOf(bodies)).toBe("complete");
  });
});

describe("whitespace does not move the label", () => {
  it("reads the same label as the column path for a body padded across the floor", async () => {
    // 390 characters of body plus 15 trailing spaces: 405 raw, 390 trimmed. The floor is 400, so the trimmed comparison
    // said `snippet` and the raw column said `complete` - the same posting labelled two ways depending on which route
    // the reader was on. Both now measure the raw length the column is stamped from.
    const padded = "x".repeat(390) + " ".repeat(15);
    expect(padded.length).toBe(405);
    expect(padded.trim().length).toBe(390);

    const bodies = await readStoredDescriptions(
      fakeClient({ text: [{ job_id: "padded", description_text: padded }] }).client,
      ["padded"]
    );
    const deferred = await readDeferredDescriptions(
      fakeClient({ chars: [{ job_id: "padded", description_chars: padded.length }] }).client,
      ["padded"]
    );
    const stateOf = (map: Map<string, any>) => {
      const row: any = { description: "" };
      hydrateScoreInputRow(row, map.get("padded"));
      return row.descriptionState;
    };
    expect(stateOf(bodies)).toBe("complete");
    expect(stateOf(deferred.map)).toBe("complete");
  });
});
