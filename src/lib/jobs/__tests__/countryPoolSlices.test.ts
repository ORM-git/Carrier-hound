import { describe, expect, it } from "vitest";
import { compareCountryPoolRows, countrySliceRefillLimits, readCountryPoolSlices } from "@/lib/jobs/countryPoolSlices";

const row = (i: number, posted_at: string | null = "2026-12-18T01:00:00.000Z") => ({ id: String(i).padStart(5, "0"), posted_at });
const range = (size: number) => Array.from({ length: size }, (_, i) => i);

async function compareToSingleQuery(slices: ReturnType<typeof row>[][], limit = 1000) {
  // Fixtures use a single timestamp, so the original SQL ORDER BY is independently known: higher ID first.
  const byId = (a: { id: string }, b: { id: string }) => Number(b.id) - Number(a.id);
  const legacy = slices.flat().sort(byId).slice(0, limit);
  const calls: Array<[number, number, string | undefined]> = [];
  const result = await readCountryPoolSlices(range(slices.length), limit, async (slice, take, after) => {
    calls.push([slice, take, after?.id]);
    const candidates = slices[slice].slice().sort(byId);
    return { error: null, data: candidates.filter((r) => !after || byId(r, after) > 0).slice(0, take) };
  });
  expect(result.error).toBeNull();
  expect(result.data?.map((r) => r.id)).toEqual(legacy.map((r) => r.id));
  return calls;
}

describe("adaptive ordered country slices", () => {
  it("matches the old top 1000 when the slices overlap in recency", async () => {
    await compareToSingleQuery(range(4).map((s) => range(640).map((i) => row(i * 4 + s))));
  });

  it("allows one slice to supply all 1000 winners with bounded refills based on known rows", async () => {
    const calls = await compareToSingleQuery(range(4).map((s) => range(1100).map((i) => row(i + s * 2000))));
    expect(calls.map(([s, take]) => [s, take])).toEqual([[0, 250], [1, 250], [2, 250], [3, 250], [1, 250], [2, 500], [3, 750]]);
  });

  it("does not truncate the merge when a slice exhausts early or is empty", async () => {
    const calls = await compareToSingleQuery([[], [row(9000)], range(300).map((i) => row(i + 5000)), range(1200).map((i) => row(i))]);
    expect(calls.slice(4).map(([s, take]) => [s, take])).toEqual([[2, 749], [3, 499]]);
  });

  it("subtracts only known other rows ahead of the slice boundary", () => {
    expect(countrySliceRefillLimits([[row(10), row(8)], [row(9), row(6)], [row(7), row(5)], [row(4)]], 2, 5)).toEqual([2, 0, 0, 0]);
  });

  it("uses SQL chronology to the microsecond, nulls last, and descending id on a tie", () => {
    const a = row(1, "2026-12-18T01:00:00.000001Z");
    const b = row(2, "2026-12-17T20:00:00.000002-05:00");
    const c = row(3, "2026-12-18T01:00:00.000002+00:00");
    expect([a, b, c, row(9, null)].sort(compareCountryPoolRows).map((r) => r.id)).toEqual([c.id, b.id, a.id, "00009"]);
  });

  it("does not pass a partial country pool off as a result if a refill fails", async () => {
    const error = new Error("refill failed");
    const result = await readCountryPoolSlices([0, 1], 4, async (s, _take, after) => after
      ? { data: null, error }
      : { data: s === 0 ? [row(10), row(9)] : [], error: null });
    expect(result).toEqual({ data: null, error });
  });
});
