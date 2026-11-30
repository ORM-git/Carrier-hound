// Row 20 contract, synthetic fixtures only. Groups here are NOT live canonical vacancies.
import { describe, expect, it } from "vitest";
import { CONTRACT_VERSION, groupMultiLocationVacancies, type SourceListing } from "@/lib/jobs/multiLocationVacancy";

const POLICY = { policyVersion: "test-p1", ambiguousLocationKeys: ["Unspecified", "Multiple Locations"], ambiguousTitles: ["Various Roles"] };
let n = 0;
const L = (o: Partial<SourceListing> = {}): SourceListing => {
  n++;
  return {
    rowId: `r${n}`, source: "greenhouse", sourceJobId: `gh-${n}`, employerKey: "company:acme", normalizedTitle: "Backend Engineer",
    canonicalVacancyId: null, locationText: "London, UK", locationKey: "london, uk", workModel: "onsite",
    isActive: true, status: "active", postedAt: "2026-11-20T00:00:00Z", firstSeenAt: `2026-11-25T00:00:${String(n % 60).padStart(2, "0")}Z`,
    lastSeenAt: "2026-11-30T00:00:00Z", applyUrl: `https://boards.example/acme/${n}`, ...o,
  };
};
const run = (rows: SourceListing[], policy: unknown = POLICY) => groupMultiLocationVacancies(rows, policy);
const locs = (r: ReturnType<typeof run>) => r.vacancies.map((v) => v.locations.map((e) => e.locationKey));

describe("row 20 multi-location vacancy contract", () => {
  it("1. same employer + title across two explicit locations is one candidate with two children", () => {
    const r = run([L(), L({ locationText: "Berlin", locationKey: "Berlin, DE" })]);
    expect(r).toMatchObject({ contractVersion: CONTRACT_VERSION, policyVersion: "test-p1", status: "ok" });
    expect(r.vacancies).toHaveLength(1);
    expect(locs(r)).toEqual([["london, uk", "berlin, de"]]);
  });

  it("2. same employer/title/location on two sources is a cross-board duplicate, not a new location", () => {
    const gh = L();
    const lv = L({ source: "lever", sourceJobId: "lv-1" });
    const r = run([gh, lv]);
    expect(locs(r)).toEqual([["london, uk"]]);
    expect(r.crossBoardDuplicates).toEqual([{ row: lv, ofRowId: gh.rowId, priorRowIds: [gh.rowId] }]);
    expect(r.repostCandidates).toEqual([]);
  });

  it("3. the same (source, source_job_id) seen again is an update", () => {
    const a = L();
    const again = { ...a, rowId: "r-again", firstSeenAt: "2026-11-26T00:00:00Z" };
    const r = run([a, again]);
    expect(r.exactDuplicates).toEqual([{ row: again, ofRowId: a.rowId }]);
    expect(locs(r)).toEqual([["london, uk"]]);
    expect(r.crossBoardDuplicates.length + r.repostCandidates.length).toBe(0);
  });

  it("4. a repost (row 39 rule) stays separate from the first arrival and keeps prior evidence", () => {
    const expired = L({ isActive: false, status: "expired" });
    const repost = L(); // same board, new source_job_id
    const r = run([expired, repost]);
    expect(r.vacancies[0].locations.map((e) => e.row.rowId)).toEqual([expired.rowId]);
    expect(r.repostCandidates).toEqual([{ row: repost, priorRowIds: [expired.rowId] }]);
    // Expired on another board is a repost too, not a cross-board duplicate.
    const r2 = run([L({ isActive: false, status: "expired" }), L({ source: "lever" })]);
    expect(r2.repostCandidates).toHaveLength(1);
    expect(r2.crossBoardDuplicates).toEqual([]);
  });

  it("5. different employer evidence never merges", () => {
    const r = run([L(), L({ employerKey: "company:acme-holdings" })]);
    expect(r.vacancies).toHaveLength(2);
  });

  it("6. different or ambiguous titles never merge", () => {
    const r = run([L(), L({ normalizedTitle: "Senior Backend Engineer" }), L({ normalizedTitle: "various roles" })]);
    expect(r.vacancies.map((v) => v.normalizedTitle)).toEqual(["backend engineer", "senior backend engineer"]);
    expect(r.unknown.map((u) => u.reason)).toEqual(["ambiguous_title"]);
  });

  it("7. remote and onsite stay separate per location; a conflict at one location is not merged", () => {
    const r = run([L(), L({ locationText: "Remote (UK)", locationKey: "remote, uk", workModel: "remote" })]);
    expect(r.vacancies[0].locations.map((e) => [e.locationKey, e.workModel])).toEqual([["london, uk", "onsite"], ["remote, uk", "remote"]]);
    const first = L();
    const clash = L({ source: "lever", workModel: "hybrid" });
    const c = run([first, clash]);
    expect(c.unknown).toEqual([{ row: clash, reason: "conflicting_work_model", detail: "work model hybrid vs onsite at london, uk", conflictsWith: [first.rowId] }]);
    expect(c.crossBoardDuplicates).toEqual([]);
  });

  it("8. Unicode keys normalize consistently without merging distinct cities", () => {
    const nfc = "Zürich", nfd = "Zürich";
    const r = run([
      L({ locationKey: nfc }), L({ locationKey: ` ${nfd.toUpperCase()} `, source: "lever" }),
      L({ locationKey: "東京" }), L({ locationKey: "大阪" }),
      L({ locationKey: "Portland, OR" }), L({ locationKey: "Portland, ME" }),
      L({ locationKey: "São Paulo" }), L({ locationKey: "Sao Paulo" }),
    ]);
    expect(locs(r)).toEqual([["zürich", "東京", "大阪", "portland, or", "portland, me", "são paulo", "sao paulo"]]);
    expect(r.crossBoardDuplicates).toHaveLength(1); // NFC and NFD Zürich are the same place
  });

  it("9. missing employer, title, location, identity or timestamp evidence is unknown", () => {
    const bad = [L({ employerKey: null }), L({ normalizedTitle: " " }), L({ locationKey: null }), L({ sourceJobId: "" }),
      L({ source: "" }), L({ firstSeenAt: "" }), L({ isActive: undefined as unknown as boolean })];
    const r = run(bad);
    expect(r.vacancies).toEqual([]);
    expect(r.unknown.map((u) => u.reason)).toEqual(Array(7).fill("missing_evidence"));
    expect(r.unknown.map((u) => u.row)).toEqual(bad);
    for (const p of [undefined, {}, { ...POLICY, policyVersion: "" }, { ...POLICY, ambiguousTitles: undefined }])
      expect(groupMultiLocationVacancies([L()], p)).toMatchObject({ status: "invalid", vacancies: [] });
  });

  it("conflicting canonical vacancy ids do not merge and name the rejected candidate", () => {
    const a = L({ canonicalVacancyId: "REQ-1" });
    const b = L({ locationKey: "Berlin", canonicalVacancyId: "REQ-2" });
    const r = run([a, b]);
    expect(locs(r)).toEqual([["london, uk"]]);
    expect(r.unknown).toMatchObject([{ row: b, reason: "conflicting_canonical_identity", conflictsWith: [a.rowId] }]);
  });

  it("children keep source-provided location and work model unchanged", () => {
    const row = L({ locationText: "  LONDON, UK ", locationKey: "LONDON,  UK", workModel: "On-site" });
    const e = run([row]).vacancies[0].locations[0];
    expect(e).toEqual({ locationKey: "london, uk", sourceLocationKey: "LONDON,  UK", locationText: "  LONDON, UK ", workModel: "On-site", row });
  });
});

describe("10. negative controls", () => {
  it("employer industry is not employer identity", () => {
    const rows = [L({ employerKey: "company:a" }), L({ employerKey: "company:b" })].map((x) => ({ ...x, industry: "fintech" }));
    expect(run(rows).vacancies).toHaveLength(2);
  });
  it("no location is guessed from text, and a combined multi-location string is not split", () => {
    const r = run([L({ locationKey: null, locationText: "London" }), L({ locationKey: "London; Paris" }), L({ locationKey: "unspecified" })]);
    expect(r.vacancies).toEqual([]);
    expect(r.unknown.map((u) => u.reason)).toEqual(["missing_evidence", "ambiguous_location", "ambiguous_location"]);
  });
  it("a repost is not collapsed into the first arrival", () => {
    const r = run([L({ isActive: false, status: "expired" }), L()]);
    expect(r.vacancies[0].locations).toHaveLength(1);
    expect(r.repostCandidates).toHaveLength(1);
  });
  it("conflicting evidence is reported, not hidden", () => {
    const rows = [L(), L({ source: "lever", workModel: "remote" })];
    const r = run(rows);
    const accounted = r.vacancies.flatMap((v) => v.locations.map((e) => e.row)).length
      + r.exactDuplicates.length + r.crossBoardDuplicates.length + r.repostCandidates.length + r.unknown.length;
    expect(accounted).toBe(rows.length);
    expect(r.unknown[0].conflictsWith).toEqual([rows[0].rowId]);
  });
});
