import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  __setBoardSeenCapabilitiesForTests,
  INGEST_BULK_UPDATES_FLAG,
  planExistingWrites,
  updateExistingJobs,
} from "../../../../scripts/ingest";
import { isAbsentCountryCode, keepStoredCountryCode } from "../../../../scripts/utils/storedCountryCode";
import { cleanText, detectCountryCode } from "../../../../scripts/utils/sanitizer";

/**
 * An absent country code must not destroy a stored one (owner, 29 Dec 2026).
 *
 * Both TS write paths rebuild the row from the fetch: the bulk rpc('jobs_apply_updates') sets every key it is sent,
 * and the per-row .update() does the same. A fetch that could not place the posting sent country_code: null, and the
 * stored code was overwritten. The rule: NULL, empty or whitespace never replaces a stored code; any code replaces it,
 * including a different one; nothing else changes.
 */

type Case = { name: string; stored: string | null; incoming: string | null; expected: string | null };
const CASES: Case[] = [
  { name: "stored code, incoming NULL: kept", stored: "US", incoming: null, expected: "US" },
  { name: "stored code, incoming empty: kept", stored: "US", incoming: "", expected: "US" },
  { name: "stored code, incoming whitespace: kept", stored: "US", incoming: "  ", expected: "US" },
  { name: "stored code, incoming different code: replaced", stored: "US", incoming: "GB", expected: "GB" },
  { name: "stored NULL, incoming code: filled", stored: null, incoming: "IN", expected: "IN" },
  { name: "stored NULL, incoming NULL: stays NULL", stored: null, incoming: null, expected: null },
  // The amendment (29 Dec 2026): XX never replaces a stored real code.
  { name: "stored IN, incoming XX: kept", stored: "IN", incoming: "XX", expected: "IN" },
  { name: "stored DE, incoming XX: kept", stored: "DE", incoming: "XX", expected: "DE" },
  { name: "stored NULL, incoming XX: filled", stored: null, incoming: "XX", expected: "XX" },
  { name: "stored XX, incoming real code: replaced", stored: "XX", incoming: "DE", expected: "DE" },
  { name: "stored XX, incoming XX: stays XX", stored: "XX", incoming: "XX", expected: "XX" },
];

describe("the rule", () => {
  it("treats NULL, undefined, empty and whitespace as absent, and nothing else", () => {
    for (const v of [null, undefined, "", " ", "\t\n"]) expect(isAbsentCountryCode(v)).toBe(true);
    for (const v of ["US", "XX", " in "]) expect(isAbsentCountryCode(v)).toBe(false); // XX is a code, not an absence
  });

  it.each(CASES)("$name", ({ stored, incoming, expected }) => {
    expect(keepStoredCountryCode({ country_code: incoming }, { country_code: stored }).country_code ?? null).toBe(expected);
  });

  it("does not add a key the payload never sent, and leaves every other column alone", () => {
    expect(keepStoredCountryCode({ title: "x" } as any, { country_code: "US" })).toEqual({ title: "x" });
    const out = keepStoredCountryCode({ title: "New", location: "", country_code: null }, { country_code: "US", location: "Austin, TX" });
    expect(out).toEqual({ title: "New", location: "", country_code: "US" });
  });
});

const LIVE = { is_active: true, status: "active" };
const COMPARE = ["title", "country_code", "is_active", "status"];

describe("the change plan (what decides whether either write runs)", () => {
  const plan = (stored: string | null, incoming: string | null, title = "Backend Engineer") =>
    planExistingWrites(
      [{ title, country_code: incoming, source_job_id: "s1" }],
      [{ source_job_id: "s1" } as any],
      [{ id: "job-1", source: "greenhouse", row: { ...LIVE, title: "Backend Engineer", country_code: stored } }],
      COMPARE
    );

  it("a kept code alone causes no write", () => {
    for (const incoming of [null, "", "  "]) {
      const p = plan("US", incoming);
      expect(p.toUpdate, `incoming ${JSON.stringify(incoming)}`).toEqual([]);
      expect(p.unchanged.length).toBe(1);
    }
  });

  it("a real change beside a NULL code is still written, carrying the stored code", () => {
    const p = plan("US", null, "Senior Backend Engineer");
    expect(p.toUpdate.length).toBe(1);
    expect(p.toUpdate[0].item.title).toBe("Senior Backend Engineer");
    expect(p.toUpdate[0].item.country_code).toBe("US");
    expect(p.toUpdate[0].changedColumns).toEqual(["title"]);
  });

  // What the resolver really returns, not an assumed code. Since 29 Dec a board that sends no location ('Unspecified', as
  // keka.ts builds it) resolves to null, which the original rule keeps. XX still arrives for a label that names no one
  // place, and that is the write the amendment stops.
  it.each([
    ["no location", "", null],
    ["Multiple Locations", "Multiple Locations", "XX"],
    ["Location TBD", "Location TBD", "XX"],
  ])("a repaired code survives a re-fetch whose board sends %s, and causes no write", (_label, sent, resolved) => {
    const location = cleanText(sent || "Unspecified");
    const incoming = detectCountryCode(location);
    expect(incoming).toBe(resolved);
    for (const repaired of ["IN", "DE"]) {
      const p = planExistingWrites(
        [{ title: "Backend Engineer", location, country_code: incoming, source_job_id: "s1" }],
        [{ source_job_id: "s1" } as any],
        [{ id: "job-1", source: "keka", row: { ...LIVE, title: "Backend Engineer", location, country_code: repaired } }],
        ["title", "location", "country_code", "is_active", "status"]
      );
      expect(p.toUpdate, `stored ${repaired}`).toEqual([]);
      expect(p.unchanged.length).toBe(1);
    }
  });

  it("a different code is a change and is written", () => {
    const p = plan("US", "GB");
    expect(p.toUpdate.length).toBe(1);
    expect(p.toUpdate[0].item.country_code).toBe("GB");
  });
});

function fakeClient() {
  const perRow: any[] = [];
  const bulk: any[] = [];
  const client = {
    from(_table: string) {
      return {
        select: () => ({ in: async () => ({ data: [], error: null }) }),
        update: (payload: any) => ({
          eq: (_c: string, id: string) => {
            perRow.push({ id, ...payload });
            return { lt: () => ({ select: async () => ({ data: [{ id }], error: null }) }) };
          },
        }),
      };
    },
    rpc: async (_fn: string, args: { p_updates: any[] }) => {
      if (args.p_updates.length === 0) return { data: [], error: null };
      bulk.push(...args.p_updates);
      return { data: args.p_updates.map((r) => ({ job_id: r.id })), error: null };
    },
  };
  return { client, perRow, bulk };
}

const stats = () => ({ inserted: 0, updated: 0, failed: 0, writtenSourceJobIds: new Set<string>() }) as any;
const toUpdate = () =>
  CASES.map((c, i) => ({
    id: `job-${i}`,
    // A real change rides beside every code, so each row is written and the code it carries can be read.
    item: { title: "Senior Backend Engineer", country_code: c.incoming },
    original: { source_job_id: `s${i}` } as any,
    stored: { ...LIVE, title: "Backend Engineer", country_code: c.stored },
  }));

describe("the per-row .update() write (scripts/ingest.ts, updateExistingJobs)", () => {
  it.each(CASES.map((c, i) => [c.name, i] as const))("%s", async (_name, i) => {
    const { client, perRow, bulk } = fakeClient();
    await updateExistingJobs(client, toUpdate(), stats(), false, 0, 1);
    expect(bulk).toEqual([]);
    const row = perRow.find((r) => r.id === `job-${i}`);
    expect(row, "the row was written").toBeTruthy();
    expect(row.title).toBe("Senior Backend Engineer");
    expect(row.country_code ?? null).toBe(CASES[i].expected);
  });
});

describe("the bulk rpc('jobs_apply_updates') write (scripts/ingest.ts, tryBulkUpdateChunk)", () => {
  const before = process.env[INGEST_BULK_UPDATES_FLAG];
  beforeEach(() => {
    process.env[INGEST_BULK_UPDATES_FLAG] = "true";
    __setBoardSeenCapabilitiesForTests({ bulkFunction: true });
  });
  afterEach(() => {
    if (before === undefined) delete process.env[INGEST_BULK_UPDATES_FLAG];
    else process.env[INGEST_BULK_UPDATES_FLAG] = before;
    __setBoardSeenCapabilitiesForTests({ bulkFunction: false });
  });

  it.each(CASES.map((c, i) => [c.name, i] as const))("%s", async (_name, i) => {
    const { client, perRow, bulk } = fakeClient();
    await updateExistingJobs(client, toUpdate(), stats(), false, 0, 25);
    expect(perRow, "the bulk call settled the chunk").toEqual([]);
    const row = bulk.find((r) => r.id === `job-${i}`);
    expect(row, "the row was in the bulk call").toBeTruthy();
    expect(row.title).toBe("Senior Backend Engineer");
    expect(row.country_code ?? null).toBe(CASES[i].expected);
  });
});
