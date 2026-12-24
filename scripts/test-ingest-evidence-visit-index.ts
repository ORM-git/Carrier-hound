/**
 * The evidence half of the visit index (24 Dec 2026).
 *
 * Why it exists: a fire that is cancelled writes no ingest_runs row, so `buildVisitIndex` - which reads the runs' own
 * per_source_counts - never sees anything that fire read. The next visit then treats those sources as unvisited,
 * promotes them again, and re-walks the front of the slice while the back stays untouched. The evidence table is
 * written per board as the run goes and survives cancellation, so it is the only record of what a killed fire did.
 *
 * These cells pin the two things that can go wrong silently: an evidence row that is ignored when it should count (the
 * cancelled fire's work is thrown away again), and an evidence row that is counted when it should not (a board looks
 * read when it never was, and it is never promoted back).
 *
 * Offline only: no database, no network. The loader is exercised through a stub client.
 * Run: npx tsx scripts/test-ingest-evidence-visit-index.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildVisitIndex,
  evidenceKeyIndex,
  mergeEvidenceVisits,
  promoteNeverVisited,
  loadEvidenceVisits,
  EVIDENCE_VISIT_WINDOW_HOURS,
} from "./ingest";

const here = path.dirname(fileURLToPath(import.meta.url));

const slice = [
  { id: "bamboohr-revpanda", name: "Revpanda", type: "bamboohr", target: "revpanda" },
  { id: "paylocity-quarterdeck-resort", name: "Quarterdeck", type: "paylocity", target: "14d6aeae-9baa-4185-89ad-d560e1f995b5" },
];

// 1. A cancelled fire leaves evidence and no run row. Without this, the board is promoted all over again.
{
  const lastVisited = buildVisitIndex([]); // no run rows at all: the cancelled-fire case
  const merged = mergeEvidenceVisits(
    lastVisited,
    [{ source: "bamboohr", board: "revpanda", created_at: "2026-12-24T06:20:00.000Z" }],
    evidenceKeyIndex(slice)
  );
  assert.equal(merged, 1, "the evidence row must be merged");
  assert.equal(lastVisited.get("bamboohr-revpanda"), "2026-12-24T06:20:00.000Z", "the source must be indexed as visited");
  const promo = promoteNeverVisited(slice, lastVisited, 1800, new Map());
  assert.deepEqual(promo.promoted.map((s) => s.id), ["paylocity-quarterdeck-resort"], "only the unread board is promoted");
}

// 2. Evidence only ever moves a source forward: a run row that is newer wins, and an older evidence row changes nothing.
{
  const lastVisited = buildVisitIndex([
    { started_at: "2026-12-24T10:00:00.000Z", per_source_counts: { "bamboohr-revpanda": 3 } },
  ]);
  const newer = mergeEvidenceVisits(
    lastVisited,
    [{ source: "bamboohr", board: "revpanda", created_at: "2026-12-24T12:00:00.000Z" }],
    evidenceKeyIndex(slice)
  );
  assert.equal(newer, 1, "a newer evidence row moves the source forward");
  assert.equal(lastVisited.get("bamboohr-revpanda"), "2026-12-24T12:00:00.000Z");

  const older = mergeEvidenceVisits(
    lastVisited,
    [{ source: "bamboohr", board: "revpanda", created_at: "2026-12-24T09:00:00.000Z" }],
    evidenceKeyIndex(slice)
  );
  assert.equal(older, 0, "an older evidence row must not move it backwards");
  assert.equal(lastVisited.get("bamboohr-revpanda"), "2026-12-24T12:00:00.000Z");
}

// 3. Evidence for a board that is not wired must not invent a visit for a wired one. This is the 74 workday keys and
// the doubled ashby:ashby:* keys in production, which map to no enabled config entry.
{
  const lastVisited = buildVisitIndex([]);
  const merged = mergeEvidenceVisits(
    lastVisited,
    [
      { source: "workday", board: "workday:acme", created_at: "2026-12-24T06:00:00.000Z" },
      { source: "ashby", board: "ashby:ashby", created_at: "2026-12-24T06:00:00.000Z" },
    ],
    evidenceKeyIndex(slice)
  );
  assert.equal(merged, 0, "unwired boards must not be joined onto wired ones");
  assert.equal(lastVisited.size, 0);
}

// 4. The join is case-insensitive, because buildSourceId lowercases and the stored board token may not be.
{
  const lastVisited = buildVisitIndex([]);
  const merged = mergeEvidenceVisits(
    lastVisited,
    [{ source: "BambooHR", board: "RevPanda", created_at: "2026-12-24T06:00:00.000Z" }],
    evidenceKeyIndex(slice)
  );
  assert.equal(merged, 1, "case must not lose the join");
  assert.ok(lastVisited.has("bamboohr-revpanda"));
}

// 5. A source whose target cannot produce a key is skipped, not fatal: the run-row index still covers it.
{
  const idx = evidenceKeyIndex([
    { id: "broken-1", type: "bamboohr", target: "" },
    { id: "ok-1", type: "bamboohr", target: "revpanda" },
  ]);
  assert.equal(idx.get("bamboohr:revpanda"), "ok-1", "the join key is type:target and the value is the config id");
  assert.equal(idx.size, 1, "only the usable source is indexed");
}

// 6. The loader reads the slice, scopes to the window, and fails open on a broken client.
async function loaderCells(): Promise<void> {
  const asked: { board: unknown; since?: string }[] = [];
  const client = {
    from() {
      return {
        select() { return this; },
        gte(_col: string, value: string) { asked.push({ board: "gte", since: value }); return this; },
        in(_col: string, values: unknown[]) { asked.push({ board: values }); return this; },
        order() {
          return Promise.resolve({
            data: [{ source: "bamboohr", board: "revpanda", created_at: "2026-12-24T06:00:00.000Z" }],
            error: null,
          });
        },
      };
    },
  } as any;
  const since = "2026-12-23T00:00:00.000Z";
  const rows = await loadEvidenceVisits(client, slice, since);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].board, "revpanda");
  assert.equal(asked[0].since, since, "the window is applied");

  const broken = { from() { throw new Error("no table"); } } as any;
  assert.deepEqual(await loadEvidenceVisits(broken, slice, since), [], "a broken client returns nothing rather than throwing");
  assert.deepEqual(await loadEvidenceVisits(null, slice, since), [], "no client returns nothing");
  assert.equal(EVIDENCE_VISIT_WINDOW_HOURS, 48);
}

// 7. The wiring: the read happens in the visit-order block, before anything is ordered, and the merge is what feeds it.
{
  const source = fs.readFileSync(path.join(here, "ingest.ts"), "utf8");
  assert.match(source, /const lastVisited = buildVisitIndex\(runHistory\);/);
  const orderBlock = source.slice(source.indexOf("const lastVisited = buildVisitIndex(runHistory);"));
  const mergeAt = orderBlock.indexOf("mergeEvidenceVisits(lastVisited");
  const promoteAt = orderBlock.indexOf("promoteNeverVisited(sources, lastVisited");
  assert.ok(mergeAt > 0, "the evidence merge must be wired");
  assert.ok(promoteAt > mergeAt, "the merge must happen before the promotion decides what is unvisited");
  assert.match(source, /from\("job_fetch_evidence"\)/, "the loader reads the evidence table");
}

loaderCells()
  .then(() => {
    console.log("ingest evidence visit index test: all passed");
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
