import { beforeEach, describe, expect, it, vi } from "vitest";

// Owner, 19 Dec 2026, on a live walk of build 460578e642e9: every masked card on the default /jobs page printed the
// pool mapper's substitutes - place "Remote", pay "Unlisted" - and carried no blur at all, and the rows the server had
// opened sat at the tail of the page instead of leading it. Both symptoms came from one collapsed value: the pool
// reads the `jobs_public` view, that view has no comp_masked column, and `row.comp_masked === true` answered FALSE for
// every row - which is the card's signal for "the server opened this row for you".
//
// These pin the two halves of the fix: the flag stays three-valued, and a list of pool-shaped rows still lets the
// rows the server opened lead.

const getSession = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession } }),
}));

const { compMaskedFromRow, openRowsRequestParams, poolRowToLiveJob } = await import("@/lib/jobs/service");
const { openRowsFirst, OPEN_ROWS_PER_CATEGORY } = await import("@/lib/jobs/openRows");

beforeEach(() => {
  getSession.mockReset();
  getSession.mockResolvedValue({ data: { session: null } });
});

describe("compMaskedFromRow", () => {
  it("a pool row that carries no flag is not 'opened'", () => {
    // The shape jobs_public actually serves: no comp_masked column, so no key at all.
    expect(compMaskedFromRow({})).toBeNull();
    expect(compMaskedFromRow({ comp_masked: undefined })).toBeNull();
    expect(compMaskedFromRow(null)).toBeNull();
  });

  it("an explicit true still masks and an explicit false still opens", () => {
    expect(compMaskedFromRow({ comp_masked: true })).toBe(true);
    expect(compMaskedFromRow({ comp_masked: false })).toBe(false);
  });
});

describe("openRowsFirst on a pool-shaped page", () => {
  const poolRow = (id: string) => ({ id, comp_masked: null as boolean | null });

  it("puts the rows the server opened above the pool's own rows", () => {
    const rows = [poolRow("p1"), poolRow("p2"), { id: "open1", comp_masked: false as boolean | null }, poolRow("p3")];
    expect(openRowsFirst(rows).map((r) => r.id)).toEqual(["open1", "p1", "p2", "p3"]);
  });

  it("leaves a list where every row claims to be open untouched - the shape that hid the bug", () => {
    // Before the fix every pool row was stamped false, so there was no masked row to separate and the helper returned
    // the list exactly as the ranking left it. That is why the opened rows could not lead, and why a page could look
    // correct in the suite and wrong live.
    const rows = [{ id: "a", comp_masked: false as boolean | null }, { id: "b", comp_masked: false as boolean | null }];
    expect(openRowsFirst(rows)).toBe(rows);
  });
});

describe("openRowsRequestParams", () => {
  it("asks for a batch wider than the five the page opens", () => {
    // Five distinct roles have to be reachable inside the batch. Two rows of one role in a batch of exactly five leave
    // the picker with four, which is the live 19 Dec reading.
    const params = openRowsRequestParams({});
    expect(params.get("page")).toBe("1");
    expect(params.get("pageSize")).toBe(String(OPEN_ROWS_PER_CATEGORY * 2));
    expect(Number(params.get("pageSize"))).toBeGreaterThan(OPEN_ROWS_PER_CATEGORY);
  });

  it("carries the reader's own filters and drops the ones that mean 'no filter'", () => {
    const params = openRowsRequestParams({
      search: "  backend ",
      category: "Engineering",
      location: "all",
      countryCode: "IN",
      salaryMin: 120000,
      sortBy: "match",
      remoteOnly: true,
    });
    expect(params.get("q")).toBe("backend");
    expect(params.get("category")).toBe("Engineering");
    expect(params.get("country_code")).toBe("IN");
    expect(params.get("salaryMin")).toBe("120000");
    expect(params.get("sortBy")).toBe("match");
    expect(params.get("remoteOnly")).toBe("true");
    expect(params.get("location")).toBeNull();
  });
});

describe("the pool mapper on a row shaped the way jobs_public serves it", () => {
  // This is the cell the keeper asked for: it drives the REAL mapper with a row that has no comp_masked column at all,
  // so putting the mapper line back to `row.comp_masked === true` reds it. A helper-only test stayed green through that
  // revert, which is exactly how the bug shipped.
  const viewRow = {
    id: "cm-1",
    title: "Director, Customer Onboarding",
    company: "Verified Employer",
    location: "",
    remote: true,
    salary_text: null,
    category: "other",
    country_code: "IL",
    job_type: "full-time",
    verified: true,
  };

  it("maps a row with no mask column to a masked row, never to an opened one", () => {
    const mapped = poolRowToLiveJob(viewRow, { isPro: false, scoredAt: Date.now() });
    expect(mapped.comp_masked).not.toBe(false);
    expect(mapped.comp_masked).toBeNull();
  });

  it("so the row the server really opened is the only one that can lead", () => {
    const masked = poolRowToLiveJob(viewRow, { isPro: false, scoredAt: Date.now() });
    const opened = poolRowToLiveJob({ ...viewRow, id: "cm-2" }, { isPro: false, scoredAt: Date.now() });
    // The server's answer for a row it opened: comp_masked false on the wire (openFirstRowsForFreeReader's filter).
    opened.comp_masked = false;
    expect(openRowsFirst([masked, opened]).map((r) => r.id)).toEqual(["cm-2", "cm-1"]);
  });
});
