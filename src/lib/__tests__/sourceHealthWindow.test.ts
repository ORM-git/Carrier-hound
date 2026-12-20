/**
 * The freshness verdict must rest on the whole seven-day window, not on the newest page of it.
 *
 * 20 Dec, at the reference times of the two red source-health runs: the window held 153 and 159 runs, and the newest
 * 50 reached back only to 12-18 09:52 / 12-18 18:51 - about 2.3 days. `rss-weworkremotely`'s newest appearance sat at
 * rank 62 and 71 (12-17 23:42), outside the sample, so the gate reported "never seen" for a source whose last write was
 * inside its own 48-hour rule. The cell below is that shape: a low-frequency family whose only row is rank 62 of 153,
 * surrounded by newer runs of other families.
 */
import { describe, it, expect } from "vitest";
import { fetchIngestRunsInWindow } from "@/lib/observability/sourceHealthRuns";
import { aggregateRunsByFamily } from "@/lib/observability/sourceFamilyAggregation";
import { evaluateSourceFreshness, type IngestRunSnapshot } from "@/lib/observability/sourceHealth";

const REF = "2026-12-20T12:00:00.000Z";
const hoursBefore = (h: number) => new Date(Date.parse(REF) - h * 3600_000).toISOString();
const SINCE = hoursBefore(7 * 24);
const FAMILIES = ["rss", "greenhouse"];

/** PostgREST's own order of operations: filter, order, then cap. A fake that ignored `limit` could not show the bug. */
class FakeIngestRunsQuery {
  private sinceValue: string | null = null;
  private beforeValue: string | null = null;
  private cap: number | null = null;

  constructor(private readonly rows: IngestRunSnapshot[]) {}

  select() {
    return this;
  }
  gte(_column: string, value: string) {
    this.sinceValue = value;
    return this;
  }
  lt(_column: string, value: string) {
    this.beforeValue = value;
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
    if (this.beforeValue) out = out.filter((r) => (r.finished_at as string) < this.beforeValue!);
    out = out.slice().sort((a, b) => String(b.finished_at).localeCompare(String(a.finished_at)));
    if (this.cap !== null) out = out.slice(0, this.cap);
    return Promise.resolve({ data: out, error: null }).then(resolve, reject);
  }
}

const fakeClient = (rows: IngestRunSnapshot[]) => ({ from: () => new FakeIngestRunsQuery(rows) });

/** 153 runs inside the window, 0.9h apart, newest 1h before the reference; index 61 is the low-frequency family's only
 *  row, at ~56h - inside the 7-day window, outside the 48-hour rule, and outside any newest-50 sample. */
function windowFixture(): { runs: IngestRunSnapshot[]; rssFinishedAt: string } {
  const runs: IngestRunSnapshot[] = [];
  for (let i = 0; i < 153; i++) {
    const finished = hoursBefore(1 + i * 0.9);
    runs.push({
      started_at: hoursBefore(1 + i * 0.9 + 0.2),
      finished_at: finished,
      status: "success",
      per_source_counts: { "greenhouse-stripe": 4, coverage: { cycle_id: `c-${i}`, shard_id: 0, expected_shards: 1 } },
    });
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
});
