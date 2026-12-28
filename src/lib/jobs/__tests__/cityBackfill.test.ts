/**
 * scripts/backfill-city.ts, against the real resolver and a fake table.
 *
 * The fake client is a table of rows and a list of the updates that were sent to it, so every cell below is about
 * what the script decided and wrote - not about a mock's opinion. The resolver is the real one.
 *
 * SPEC 24 cells: (a) a resolvable location gets a verified city AND the field it came from; (b) a row with no
 * location is 'unresolved' and still written, not dropped; (c) a remote row is 'remote', never a guessed city;
 * (d) a location naming more than one city is 'multi', never the first match; (e) a resolver that throws does not
 * fail the batch; (f) a non-India row is 'unresolved' and the summary says so.
 */
import { describe, expect, it } from "vitest";
import {
  patchFor,
  resolveRow,
  runCityBackfill,
  summaryLines,
  type CityBackfillRow,
} from "../../../../scripts/backfill-city";

function row(over: Partial<CityBackfillRow> & { id: string }): CityBackfillRow {
  return {
    title: null,
    location: null,
    description: null,
    country_code: "IN",
    remote: null,
    city: null,
    city_source: null,
    city_metro: null,
    city_status: null,
    ...over,
  };
}

function fakeTable(rows: CityBackfillRow[]) {
  const writes: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const supabase = {
    from() {
      let after: string | null = null;
      const api: any = {
        select: () => api,
        eq: () => api,
        gt: (_col: string, value: string) => {
          after = value;
          return api;
        },
        order: () => api,
        limit: async (n: number) => {
          const page = rows.filter((r) => !after || r.id > after).slice(0, n);
          return { data: page, error: null };
        },
        update: (patch: Record<string, unknown>) => ({
          eq: async (_col: string, id: string) => {
            writes.push({ id, patch });
            return { error: null };
          },
        }),
      };
      return api;
    },
  };
  return { supabase, writes };
}

describe("backfill-city: what each row is written as", () => {
  it("(a) a resolvable location gets a verified city and the field it came from", async () => {
    const rows = [
      row({ id: "j1", location: "Bengaluru, Karnataka" }),
      row({ id: "j2", title: "Product Manager, Gurugram" }),
    ];
    const { supabase, writes } = fakeTable(rows);
    await runCityBackfill(supabase, { apply: true });

    const byId = Object.fromEntries(writes.map((w) => [w.id, w.patch]));
    expect(byId.j1).toMatchObject({ city: "bengaluru", city_source: "location", city_status: "resolved" });
    expect(byId.j2).toMatchObject({ city: "gurugram", city_source: "title", city_status: "resolved" });
  });

  it("(b) a row with no location is 'unresolved' and still written - not null, not dropped", async () => {
    const { supabase, writes } = fakeTable([row({ id: "j1" })]);
    const summary = await runCityBackfill(supabase, { apply: true });

    expect(writes).toHaveLength(1);
    expect(writes[0].patch).toMatchObject({ city: null, city_source: null, city_status: "unresolved" });
    expect(summary.byStatus.unresolved).toBe(1);
    expect(summary.scanned).toBe(1);
  });

  it("(c) a remote row is 'remote', never a guessed city", async () => {
    const { supabase, writes } = fakeTable([row({ id: "j1", remote: true, location: "Remote - India" })]);
    await runCityBackfill(supabase, { apply: true });

    expect(writes[0].patch).toMatchObject({ city: null, city_source: null, city_status: "remote" });
  });

  it("(d) a location naming two cities is 'multi', never the first match", async () => {
    const { supabase, writes } = fakeTable([row({ id: "j1", location: "Pune / Bengaluru" })]);
    const summary = await runCityBackfill(supabase, { apply: true });

    expect(writes[0].patch).toMatchObject({ city: null, city_status: "multi" });
    expect(summary.byStatus.multi).toBe(1);
  });

  it("(e) a resolver that throws on one row does not fail the batch", async () => {
    const rows = [row({ id: "j1", location: "Bengaluru, Karnataka" }), row({ id: "j2", location: "Pune, Maharashtra" })];
    const { supabase, writes } = fakeTable(rows);
    const summary = await runCityBackfill(supabase, {
      apply: true,
      resolve: (r) => {
        if (r.id === "j1") throw new Error("bad row");
        return resolveRow(r);
      },
    });

    const byId = Object.fromEntries(writes.map((w) => [w.id, w.patch]));
    expect(byId.j1).toMatchObject({ city: null, city_status: "unresolved" });
    expect(byId.j2).toMatchObject({ city: "pune", city_status: "resolved" });
    expect(summary.reasons).toEqual([{ id: "j1", reason: "resolver threw: bad row" }]);
    expect(summary.failed).toBe(0);
  });

  it("(f) a non-India row is 'unresolved' and the summary says the coverage is India only", async () => {
    const { supabase, writes } = fakeTable([row({ id: "j1", country_code: "US", location: "Austin, TX" })]);
    const summary = await runCityBackfill(supabase, { apply: true });

    expect(writes[0].patch).toMatchObject({ city: null, city_status: "unresolved" });
    expect(summary.nonIndia).toBe(1);
    expect(summaryLines(summary, true).join("\n")).toMatch(/India only - 1 non-India row/);
  });
});

describe("backfill-city: the properties that make a re-run safe", () => {
  it("a row that already carries the answer is not written again", async () => {
    const resolved = resolveRow(row({ id: "j1", location: "Bengaluru, Karnataka" }));
    const { supabase, writes } = fakeTable([
      row({ id: "j1", location: "Bengaluru, Karnataka", ...patchFor(row({ id: "j1" }), resolved)! }),
    ]);
    const summary = await runCityBackfill(supabase, { apply: true });

    expect(writes).toHaveLength(0);
    expect(summary.unchanged).toBe(1);
  });

  it("a dry run writes nothing and still counts what it would write", async () => {
    const { supabase, writes } = fakeTable([row({ id: "j1", location: "Bengaluru, Karnataka" })]);
    const summary = await runCityBackfill(supabase, { apply: false });

    expect(writes).toHaveLength(0);
    expect(summary.written).toBe(1);
  });
});
