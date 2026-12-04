import { describe, expect, it } from "vitest";
import { checkRow66Plan } from "../../../../scripts/check-row66-explain.mjs";

const good = `
 Limit  (cost=812.1..812.2 rows=21)
   ->  Sort  (cost=812.1..815.0 rows=1200)
         ->  Bitmap Heap Scan on jobs  (cost=60.2..780.0 rows=1200)
               ->  BitmapOr
                     ->  Bitmap Index Scan on idx_jobs_title_trgm
                     ->  Bitmap Index Scan on idx_jobs_title_trgm
`;
const seq = ` Limit  (cost=0.00..18334.50 rows=21)\n   ->  Seq Scan on jobs\n         Filter: (title ~~* '%rust%'::text)`;

describe("row 66 EXPLAIN checker", () => {
  it("trigram bitmap plan with a Limit: PASS, names the index", () => {
    expect(checkRow66Plan(good)).toMatchObject({ pass: true, usesTrigram: true, indexes: ["idx_jobs_title_trgm"] });
  });
  it("posted_at index walk with a filter: PASS but not trigram", () => {
    const r = checkRow66Plan(" Limit\n   ->  Index Scan using jobs_posted_at_idx on jobs\n         Filter: (title ~~* '%rust%')");
    expect(r).toMatchObject({ pass: true, usesTrigram: false, indexes: ["jobs_posted_at_idx"] });
  });
  it("Seq Scan on jobs: FAIL", () => expect(checkRow66Plan(seq).pass).toBe(false));
  it("no Limit: FAIL", () => expect(checkRow66Plan(good.replace(/Limit/, "Gather")).reasons).toContain("no Limit node (query is not bounded)"));
  it("empty or error text: FAIL, never PASS", () => {
    for (const t of ["", "ERROR:  relation \"jobs\" does not exist"]) expect(checkRow66Plan(t).pass).toBe(false);
  });
});
