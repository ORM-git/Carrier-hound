/** Row 13: source-by-country inventory aggregation, with a mocked Supabase client (no network). */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { aggregate, collectInventory, fetchRows, toMarkdown } from "../../../scripts/source-country-inventory";

function mockClient(rows: Array<{ source_type: string | null; country_code: string | null }>, error?: { message: string }) {
  const calls: Array<[number, number]> = [];
  const client = {
    from(table: string) {
      expect(table).toBe("jobs_public");
      const q = {
        select(cols: string) { expect(cols).toBe("source_type,country_code"); return q; },
        order(col: string) { expect(col).toBe("id"); return q; },
        range(from: number, to: number) {
          calls.push([from, to]);
          return Promise.resolve(error ? { data: null, error } : { data: rows.slice(from, to + 1), error: null });
        },
        // Read-only: any write method would be a bug.
        insert: () => { throw new Error("write"); }, update: () => { throw new Error("write"); },
        delete: () => { throw new Error("write"); }, upsert: () => { throw new Error("write"); },
      };
      return q;
    },
  };
  return { client: client as any, calls };
}

const ROWS = [
  { source_type: "greenhouse", country_code: "US" },
  { source_type: "greenhouse", country_code: "us" },
  { source_type: "lever", country_code: "US" },
  { source_type: "lever", country_code: "GB" },
  { source_type: "ashby", country_code: null },
  { source_type: null, country_code: " " },
  { source_type: "workday", country_code: "IN" },
  { source_type: "jobspy", country_code: "NP" }, // hidden source: counted, but does not cover NP
];

describe("aggregate", () => {
  it("counts per source, per country and per country x source; NULL for blanks", () => {
    const inv = aggregate(ROWS, ["", "US", "GB", "FR", "IN", "NP"]);
    expect(inv.totalActive).toBe(8);
    expect(inv.byCountry).toEqual({ US: 3, GB: 1, NULL: 2, IN: 1, NP: 1 });
    expect(inv.bySource).toEqual({ greenhouse: 2, lever: 2, ashby: 1, NULL: 1, workday: 1, jobspy: 1 });
    expect(inv.bySourceCountry.US).toEqual({ greenhouse: 2, lever: 1 });
    expect(inv.bySourceCountry.NULL).toEqual({ ashby: 1, NULL: 1 });
    expect(inv.offeredWithZeroJobs).toEqual(["FR", "NP"]); // Worldwide "" is not a country
  });

  it("empty inventory: every offered country is zero", () => {
    expect(aggregate([], ["US", "GB"]).offeredWithZeroJobs).toEqual(["GB", "US"]);
  });
});

describe("fetchRows / collectInventory", () => {
  it("paginates until a short page, never overlapping", async () => {
    const { client, calls } = mockClient(ROWS);
    expect(await fetchRows(client, 3)).toHaveLength(8);
    expect(calls).toEqual([[0, 2], [3, 5], [6, 8]]);
  });

  it("an exact multiple of the page size reads one extra empty page", async () => {
    const { client, calls } = mockClient(ROWS.slice(0, 6));
    expect(await fetchRows(client, 3)).toHaveLength(6);
    expect(calls).toHaveLength(3);
  });

  it("a query error throws instead of reporting partial counts", async () => {
    const { client } = mockClient(ROWS, { message: "permission denied" });
    await expect(fetchRows(client, 3)).rejects.toThrow(/permission denied/);
  });

  it("compares against SUPPORTED_COUNTRIES and renders markdown", async () => {
    const { client } = mockClient(ROWS);
    const inv = await collectInventory(client, 1000);
    expect(inv.offeredWithZeroJobs).not.toContain("US");
    expect(inv.offeredWithZeroJobs).toContain("FR");
    const md = toMarkdown(inv, "2026-12-07");
    expect(md).toContain("| US | United States | 3 | greenhouse (2), lever (1) |");
    expect(md).toContain("| NULL | (no country_code) | 2 |");
  });
});

describe("owner SQL pin", () => {
  const sql = fs.readFileSync("docs/proposed/row13_source_country_inventory.READONLY.sql", "utf8");
  const body = sql.replace(/--.*$/gm, "");
  it("is read-only", () => {
    expect(body).not.toMatch(/\b(insert|update|delete|alter|drop|create|grant|revoke|truncate)\b/i);
  });
  it("its offered list equals SUPPORTED_COUNTRIES", async () => {
    const { SUPPORTED_COUNTRIES } = await import("../countries");
    const values = Array.from(body.matchAll(/\('([A-Z]{2})'\)/g), (m) => m[1]).sort();
    expect(values).toEqual(SUPPORTED_COUNTRIES.map((c) => c.code).filter(Boolean).sort());
  });
});
