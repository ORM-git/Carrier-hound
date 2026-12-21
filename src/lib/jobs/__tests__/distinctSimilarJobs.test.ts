import { describe, expect, it } from "vitest";
import { distinctSimilarJobs, similarJobsFor } from "@/lib/jobs/service";

/**
 * The Similar jobs rail, 21 Dec. Live on a direct link, five cards read "Founding Lead, Client Onboarding &
 * Implementation" - five distinct postings whose full titles are identical, and to a Free reader indistinguishable
 * because the employer is masked. The rail was the first five rows of the same-category pool, sliced, with no dedupe.
 */
const row = (id: string, title: string, company: string, companyGroupId?: string) => ({ id, title, company, companyGroupId });

describe("the Similar jobs rail shows distinct postings or nothing", () => {
  it("collapses five cards that read identically, and hides the rail when that leaves one", () => {
    const same = Array.from({ length: 5 }, (_, i) => row(`j${i}`, "Founding Lead, Client Onboarding & Implementation", "Verified Employer", `g${i}`));
    // Five ids, five companies, one title: indistinguishable to the reader, so it is one card, and one card is no rail.
    expect(distinctSimilarJobs(same, null)).toEqual([]);
  });

  it("keeps distinct postings in order and caps at five", () => {
    const rows = [
      row("a", "Backend Engineer", "Acme"),
      row("b", "backend engineer.", "Acme"), // same posting, punctuation only
      row("c", "Data Analyst", "Acme"),
      row("d", "Designer", "Beta"),
      row("e", "QA Engineer", "Gamma"),
      row("f", "Product Manager", "Delta"),
      row("g", "Writer", "Epsilon"),
    ];
    expect(distinctSimilarJobs(rows, null).map((r) => r.id)).toEqual(["a", "c", "d", "e", "f"]);
  });

  it("never collapses two different employers that share a title", () => {
    const rows = [row("a", "Backend Engineer", "Acme"), row("b", "Backend Engineer", "Beta")];
    expect(distinctSimilarJobs(rows, null).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("groups by the employer name the reader can see, not the hidden group id", () => {
    // Same masked name and title, two different hidden groups: indistinguishable to a Free reader, so one card, so no
    // rail. The group id must not rescue a card the reader cannot tell apart.
    expect(distinctSimilarJobs([row("a", "Writer", "Verified Employer", "grp-1"), row("b", "Writer", "Verified Employer", "grp-2")], null)).toEqual([]);
    // Two different visible employer names are two cards even when the group id says nothing.
    expect(distinctSimilarJobs([row("a", "Writer", "Acme"), row("b", "Writer", "Beta")], null).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("drops the job the reader is looking at, and rows with nothing to identify them", () => {
    const rows = [row("self", "Backend Engineer", "Acme"), row("blank", "", ""), row("other", "Data Analyst", "Acme"), row("third", "Designer", "Acme")];
    expect(distinctSimilarJobs(rows, "self").map((r) => r.id)).toEqual(["other", "third"]);
  });
});

/**
 * The selection half: category first, the same country only as a fallback, the job the reader is on removed. This is the
 * code that used to live inline in page.tsx with no test, and the shape row 180 is about - a page deciding its own order
 * and its own slice.
 */
describe("similarJobsFor picks the rail the same way the page used to, then dedupes it", () => {
  const job = (id: string, title: string, category: string, country: string, company = "Acme") => ({ id, title, category, country, company });

  it("puts same-category postings first and the same country only behind them", () => {
    const pool = [
      job("sel", "Backend Engineer", "engineering", "IN"),
      job("cat-1", "Data Engineer", "engineering", "US"),
      job("cat-2", "Platform Engineer", "engineering", "GB"),
      job("country-1", "Account Manager", "sales", "IN"),
      job("elsewhere", "Designer", "design", "US"),
    ];
    expect(similarJobsFor(pool, { id: "sel", category: "engineering", country: "IN" }).map((j) => j.id)).toEqual([
      "cat-1", "cat-2", "country-1",
    ]);
  });

  it("hides the rail when the category is dominated by one role", () => {
    const pool = [
      job("sel", "Founding Lead, Client Onboarding & Implementation", "operations", "IN"),
      ...Array.from({ length: 5 }, (_, i) => job(`dup${i}`, "Founding Lead, Client Onboarding & Implementation", "operations", "IN")),
    ];
    expect(similarJobsFor(pool, { id: "sel", category: "operations", country: "IN" })).toEqual([]);
  });

  it("returns nothing without a selected job", () => {
    expect(similarJobsFor([job("a", "X", "engineering", "IN")], null)).toEqual([]);
  });
});
