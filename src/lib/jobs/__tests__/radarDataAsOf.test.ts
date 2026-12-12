import { describe, expect, it } from "vitest";
import { buildRadarPayload } from "../radarAggregate";

/**
 * The radar header's dataAsOf is the finished_at of the newest completed ingest run. "Newest" has to mean the run
 * that finished last, not the one that started last: the shards are long (a 1,672-source shard ran 68.9 minutes on
 * 12 December), so a shard that started first and finished last is the newest evidence, while a shorter run that
 * began later can finish earlier. Ordering by started_at picked the shorter one and walked dataAsOf backwards.
 *
 * The fake client below sorts ingest_runs the way PostgREST/Postgres does for the order() calls the reader makes, so
 * these assertions fail if the reader asks for the wrong column or forgets that a run in flight has no finished_at.
 */

type Row = { started_at: string; finished_at: string | null; total_active: number; total_verified: number };
type Spec = { field: string; opts: { ascending?: boolean; nullsFirst?: boolean } };

function compare(a: Row, b: Row, spec: Spec): number {
  const av = (a as any)[spec.field];
  const bv = (b as any)[spec.field];
  const aNull = av === null || av === undefined;
  const bNull = bv === null || bv === undefined;
  if (aNull || bNull) {
    if (aNull && bNull) return 0;
    // Postgres default: DESC puts nulls first, ASC puts them last, unless nullsFirst says otherwise.
    const nullsFirst = spec.opts.nullsFirst ?? spec.opts.ascending === false;
    if (aNull) return nullsFirst ? -1 : 1;
    return nullsFirst ? 1 : -1;
  }
  const cmp = av < bv ? -1 : av > bv ? 1 : 0;
  return spec.opts.ascending === false ? -cmp : cmp;
}

function fakeClient(runs: Row[]) {
  return {
    from(table: string) {
      if (table === "ingest_runs") {
        const specs: Spec[] = [];
        const q: any = {};
        q.select = () => q;
        q.order = (field: string, opts: Spec["opts"] = {}) => {
          specs.push({ field, opts });
          return q;
        };
        q.limit = () => q;
        q.maybeSingle = async () => {
          const rows = [...runs].sort((a, b) => {
            for (const s of specs) {
              const c = compare(a, b, s);
              if (c !== 0) return c;
            }
            return 0;
          });
          return { data: rows[0] ?? null, error: null };
        };
        return q;
      }
      const q: any = {};
      for (const m of ["select", "or", "eq", "range"]) q[m] = () => q;
      q.then = (resolve: any) =>
        Promise.resolve(
          table === "jobs_public"
            ? {
                data: [
                  {
                    id: "j1",
                    company: "Acme",
                    title: "Dev",
                    location: "Bengaluru, India",
                    country_code: "IN",
                    remote_scope: null,
                    remote_eligibility: null,
                    verified: true,
                  },
                ],
                count: 1,
                error: null,
              }
            : { data: [], count: 0, error: null }
        ).then(resolve);
      return q;
    },
  } as any;
}

// The 12 December shape: shard 3 started at 13:18:43Z and finished at 14:37:37Z; a shorter run began at 14:00Z and
// finished at 14:10Z, so it started later but is older evidence.
const longShard: Row = { started_at: "2026-12-12T13:18:43Z", finished_at: "2026-12-12T14:37:37Z", total_active: 667227, total_verified: 533231 };
const shortLater: Row = { started_at: "2026-12-12T14:00:00Z", finished_at: "2026-12-12T14:10:00Z", total_active: 667000, total_verified: 533000 };

describe("radar dataAsOf reads the newest finished ingest run", () => {
  it("a long run that started first but finished last wins over a shorter run that started later", async () => {
    const payload = await buildRadarPayload(fakeClient([shortLater, longShard]));
    expect(payload.header.dataAsOf).toBe("2026-12-12T14:37:37Z");
  });

  it("a run still in flight is not evidence and does not become dataAsOf", async () => {
    const inFlight: Row = { started_at: "2026-12-12T16:30:00Z", finished_at: null, total_active: 0, total_verified: 0 };
    const payload = await buildRadarPayload(fakeClient([longShard, inFlight]));
    expect(payload.header.dataAsOf).toBe("2026-12-12T14:37:37Z");
  });
});
