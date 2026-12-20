/**
 * The freshness verdict must rest on the whole seven-day window, not on the newest page of it - and it must fail closed
 * when it cannot read that window.
 *
 * 20 Dec, at the reference times of the two red source-health runs: the window held 153 and 159 runs, and the newest
 * 50 reached back only to 12-18 09:52 / 12-18 18:51 - about 2.3 days. `rss-weworkremotely`'s newest appearance sat at
 * rank 62 and 71 (12-17 23:42), outside the sample, so the gate reported "never seen" for a source whose last write was
 * inside its own 48-hour rule. The first cell is that shape: a low-frequency family whose only row is rank 62 of 153.
 *
 * The rest pin the two ways a paged read can quietly become a sample again: stopping at a page cap, and a cursor that
 * skips rows sharing the boundary timestamp.
 */
import { describe, it, expect } from "vitest";
import { fetchIngestRunsInWindow } from "@/lib/observability/sourceHealthRuns";
import { aggregateRunsByFamily } from "@/lib/observability/sourceFamilyAggregation";
import { evaluateSourceFreshness, type IngestRunSnapshot } from "@/lib/observability/sourceHealth";

const REF = "2026-12-20T12:00:00.000Z";
const hoursBefore = (h: number) => new Date(Date.parse(REF) - h * 3600_000).toISOString();
const SINCE = hoursBefore(7 * 24);
const FAMILIES = ["rss", "greenhouse"];

/** PostgREST's own order of operations: filter, order (finished_at then id, both descending), then cap. A fake that
 *  ignored `limit` could not show the bug, and one that ignored the tie-break could not show the cursor's. */
class FakeIngestRunsQuery {
  private sinceValue: string | null = null;
  private keyset: string | null = null;
  private cap: number | null = null;

  constructor(private readonly rows: IngestRunSnapshot[]) {}

  select() {
    return this;
  }
  gte(_column: string, value: string) {
    this.sinceValue = value;
    return this;
  }
  /** The keyset the helper builds: `finished_at < ts` OR (`finished_at = ts` AND `id < id`). */
  or(expression: string) {
    this.keyset = expression;
    return this;
  }
  order() {
    return this;
  }
  limit(n: number) {
    this.cap = n;
    return this;
  }
  then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
    let out = this.rows.filter((r) => typeof r.finished_at === "string" && (!this.sinceValue || r.finished_at >= this.sinceValue));
    if (this.keyset) {
      const m = this.keyset.match(/^finished_at\.lt\."([^"]+)",and\(finished_at\.eq\."([^"]+)",id\.lt\."([^"]+)"\)$/);
      if (!m) throw new Error(`unexpected keyset expression: ${this.keyset}`);
      const [, ltTs, eqTs, ltId] = m;
      out = out.filter(
        (r) => (r.finished_at as string) < ltTs || ((r.finished_at as string) === eqTs && String((r as any).id) < ltId)
      );
    }
    out = out
      .slice()
      .sort((a, b) =>
        String(b.finished_at).localeCompare(String(a.finished_at)) || String((b as any).id).localeCompare(String((a as any).id))
      );
    if (this.cap !== null) out = out.slice(0, this.cap);
    return Promise.resolve({ data: out, error: null }).then(resolve, reject);
  }
}

const fakeClient = (rows: IngestRunSnapshot[]) => ({ from: () => new FakeIngestRunsQuery(rows) });

/** A client that answers every request with the same full page, whatever it was asked. */
const stuckClient = (page: IngestRunSnapshot[]) => ({
  from: () => {
    const query: any = {
      select: () => query,
      gte: () => query,
      or: () => query,
      order: () => query,
      limit: () => query,
      then: (resolve: any, reject: any) => Promise.resolve({ data: page, error: null }).then(resolve, reject),
    };
    return query;
  },
});

/** 153 runs inside the window, 0.9h apart, newest 1h before the reference; index 61 is the low-frequency family's only
 *  row, at ~56h - inside the 7-day window, outside the 48-hour rule, and outside any newest-50 sample. */
function windowFixture(): { runs: IngestRunSnapshot[]; rssFinishedAt: string } {
  const runs: IngestRunSnapshot[] = [];
  for (let i = 0; i < 153; i++) {
    const finished = hoursBefore(1 + i * 0.9);
    runs.push({
      id: `run-${i}`,
      started_at: hoursBefore(1 + i * 0.9 + 0.2),
      finished_at: finished,
      status: "success",
      per_source_counts: { "greenhouse-stripe": 4, coverage: { cycle_id: `c-${i}`, shard_id: 0, expected_shards: 1 } },
    } as IngestRunSnapshot);
  }
  const rssFinishedAt = runs[61].finished_at as string;
  runs[61] = {
    ...runs[61],
    per_source_counts: { "rss-weworkremotely": 0, coverage: { cycle_id: "c-61", shard_id: 0, expected_shards: 1 } },
  };
  return { runs, rssFinishedAt };
}

const judge = (fetched: IngestRunSnapshot[], referenceTime = REF) => {
  const { runs } = aggregateRunsByFamily(fetched, FAMILIES);
  return evaluateSourceFreshness(
    runs,
    { expectedSources: FAMILIES, sourceStaleAfterHours: 48, visitEvidence: "success_or_warning" as const },
    referenceTime
  );
};

describe("source-health reads the whole window", () => {
  it("reports a family whose only row is rank 62 of 153 by its timestamp, not as never seen", async () => {
    const { runs, rssFinishedAt } = windowFixture();
    const fetched = await fetchIngestRunsInWindow(fakeClient(runs), SINCE);

    // The judgement first, because that is the bug: a 50-row sample called this family "never seen" while its own
    // 48-hour rule had it inside the window. With the sample restored these two lines are what reds.
    const verdict = judge(fetched);
    expect(verdict.neverSeenSources).toEqual([]);
    expect(verdict.staleSources).toEqual([{ source: "rss", lastSuccessAt: rssFinishedAt }]);
    expect(verdict.status).toBe("degraded");
    expect(fetched.length).toBe(153); // and the read really was the window, not the newest page of it
  });

  it("pages past the first request instead of stopping at it", async () => {
    const { runs, rssFinishedAt } = windowFixture();
    const fetched = await fetchIngestRunsInWindow(fakeClient(runs), SINCE, { pageSize: 40 });

    expect(fetched.length).toBe(153); // four pages of 40 and a short fifth
    expect(fetched.filter((r) => r.finished_at === rssFinishedAt).length).toBe(1);
    expect(judge(fetched).staleSources).toEqual([{ source: "rss", lastSuccessAt: rssFinishedAt }]);
  });

  it("judges each family on its own rows, not on the family that happens to be newest", async () => {
    const { runs } = windowFixture();
    const verdict = judge(await fetchIngestRunsInWindow(fakeClient(runs), SINCE));
    expect(verdict.staleSources.map((s) => s.source)).toEqual(["rss"]);
    expect(verdict.neverSeenSources).toEqual([]); // greenhouse writes every run and must never be called unseen
  });

  it("throws instead of returning a partial window when the page cap is reached", async () => {
    const { runs } = windowFixture();
    await expect(fetchIngestRunsInWindow(fakeClient(runs), SINCE, { pageSize: 40, maxPages: 2 })).rejects.toThrow(/page cap/);
  });

  it("throws when a full page brings no new rows, rather than paging forever or stopping short", async () => {
    const page: (IngestRunSnapshot & { id: string })[] = [
      { id: "a", finished_at: hoursBefore(1), status: "success", per_source_counts: {} },
      { id: "b", finished_at: hoursBefore(2), status: "success", per_source_counts: {} },
    ];
    await expect(fetchIngestRunsInWindow(stuckClient(page), SINCE, { pageSize: 2 })).rejects.toThrow(/no progress/);
  });

  it("keeps both rows when two runs share a finished_at across a page boundary", async () => {
    const shared = hoursBefore(30);
    const runs: (IngestRunSnapshot & { id: string })[] = [
      { id: "a", finished_at: hoursBefore(1), status: "success", per_source_counts: {} },
      { id: "b", finished_at: shared, status: "success", per_source_counts: {} },
      { id: "c", finished_at: shared, status: "success", per_source_counts: {} },
      { id: "d", finished_at: hoursBefore(40), status: "success", per_source_counts: {} },
    ];

    const fetched = await fetchIngestRunsInWindow(fakeClient(runs), SINCE, { pageSize: 2 });
    expect(fetched.map((r: any) => r.id).sort()).toEqual(["a", "b", "c", "d"]); // a strict `<` cursor loses b or c
  });
});
