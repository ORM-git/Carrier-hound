// Owner report, 12 Dec: the guest feed showed the same role three and four times. #645 keeps every row in the table
// on purpose, so the same role renders once at read time instead.
import { describe, expect, it } from "vitest";
import { countDuplicateRows, dedupeFeedRows, feedRowKey } from "../feedDedupe";

const bare = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: "Enterprise Security Sales Specialist", company: "Acme", company_id: "co-1",
  location: "Bengaluru, India", ...over,
});

describe("one card per role", () => {
  it("collapses the five bare re-ingests of one role into one card", () => {
    const rows = ["a", "b", "c", "d", "e"].map((id) => bare(id));
    const out = dedupeFeedRows(rows);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("a"); // equal on every axis: the id breaks the tie, deterministically
    expect(countDuplicateRows(rows)).toBe(4);
  });

  it("keeps the row a reader can act on, not merely the first", () => {
    const rows = [
      bare("no-link"),
      bare("with-link", { apply_url: "https://boards.example.invalid/1" }),
      bare("with-link-and-salary", { apply_url: "https://boards.example.invalid/2", salary_text: "20L" }),
    ];
    expect(dedupeFeedRows(rows).map((r) => r.id)).toEqual(["with-link-and-salary"]);
  });

  it("breaks a completeness tie by the newest posting", () => {
    const rows = [
      bare("older", { apply_url: "https://x.invalid/1", posted_at: "2026-12-01T00:00:00Z" }),
      bare("newer", { apply_url: "https://x.invalid/2", posted_at: "2026-12-10T00:00:00Z" }),
    ];
    expect(dedupeFeedRows(rows).map((r) => r.id)).toEqual(["newer"]);
  });

  it("keeps genuinely separate openings apart", () => {
    const rows = [
      bare("a"),
      bare("b", { company_id: "co-2" }),                       // different employer
      bare("c", { title: "Counsel, Corporate M&A" }),           // different role
      bare("d", { location: "Mumbai, India" }),                 // different place
    ];
    expect(dedupeFeedRows(rows).map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("folds case, punctuation and whitespace in the title, not different words", () => {
    const rows = [bare("a", { title: "Counsel, Corporate M&A" }), bare("b", { title: "  counsel ,  corporate  m&a " })];
    expect(dedupeFeedRows(rows)).toHaveLength(1);
    expect(feedRowKey(rows[0])).toBe(feedRowKey(rows[1]));
  });

  it("keeps the page order and never mutates the input", () => {
    const rows = [bare("a"), bare("z", { title: "Other role" }), bare("b")];
    const copy = JSON.parse(JSON.stringify(rows));
    expect(dedupeFeedRows(rows).map((r) => r.id)).toEqual(["a", "z"]);
    expect(rows).toEqual(copy);
  });

  it("never collapses a row that has only a display name", () => {
    // The fixture shape the degraded-path tests use: title and company, no employer id, no location. Whether those
    // are 25 requisitions or one job 25 times is not knowable, so they are left alone.
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    expect(dedupeFeedRows(rows)).toHaveLength(25);
  });

  it("an employer identity field beats the masked display name", () => {
    // Two masked rows from different employers must not collapse just because both read "Verified Employer".
    const rows = [
      { id: "a", title: "Counsel", company: "Verified Employer", employer_identity: "co-1", location: "Delhi" },
      { id: "b", title: "Counsel", company: "Verified Employer", employer_identity: "co-2", location: "Delhi" },
    ];
    expect(dedupeFeedRows(rows)).toHaveLength(2);
  });
});
