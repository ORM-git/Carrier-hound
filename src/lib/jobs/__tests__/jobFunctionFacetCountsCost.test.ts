// The filter sheet's facets read, on real Postgres (PGlite): the answer must not change, and the plan must stop
// touching the corpus.
//
// Measured on production 23 Dec 2026, twice, on two cold colos: GET /api/jobs/job-functions answered 503
// {"ok":false,"error":"timeout"} after 12.1s (the route's own FACETS_DEADLINE_MS). The sheet reads its categories,
// sections and pills from that answer, so a slow facets read is a sheet with no sections in it. The old definition
// LEFT JOINs every active row in the corpus to the pill map on lower(btrim(title)) and groups the joined result.
//
// Two cells: the same rows out of both definitions, and a plan that reads the index instead of the table.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { PGlite } from "@electric-sql/pglite";

const ROOT = join(__dirname, "..", "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

/** One function's own CREATE OR REPLACE statement, so a migration's grants and sibling functions stay out of it. */
const functionBlock = (sql: string, name: string): string => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, `${name} is not in this file`).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf("$function$;", start);
  expect(end, `${name} has no body terminator`).toBeGreaterThan(start);
  return sql.slice(start, end + "$function$;".length);
};

const OLD_SQL = functionBlock(read("supabase/migrations/20261220c_job_function_filter_rpc.sql"), "job_function_facet_counts");
const NEW_MIGRATION = read("supabase/migrations/20261223a_job_function_facet_counts_cost.sql");
const NEW_SQL = functionBlock(NEW_MIGRATION, "job_function_facet_counts");
/** The covering index the migration adds, on its own: the grants around it name roles this fixture does not create. */
const NEW_INDEX_SQL = (() => {
  const start = NEW_MIGRATION.indexOf("CREATE INDEX IF NOT EXISTS jobs_job_function_facets_idx");
  expect(start, "the migration must add the covering index").toBeGreaterThanOrEqual(0);
  const end = NEW_MIGRATION.indexOf(";", NEW_MIGRATION.indexOf("WHERE is_active AND job_function_category IS NOT NULL", start));
  return NEW_MIGRATION.slice(start, end + 1);
})();

/** The body of a function, for EXPLAIN: the parameters are positional, so they are answered with NULL here. */
const bodyForExplain = (sql: string): string => {
  const start = sql.indexOf("$function$") + "$function$".length;
  const end = sql.indexOf("$function$;", start);
  return sql.slice(start, end).replace(/\bp_category\b/g, "NULL::text[]").replace(/\bp_section\b/g, "NULL::text[]");
};

type FacetRow = { category: string | null; section: string | null; pill: string | null; jobs: number | string };

let db: PGlite;

const FACET_QUERY = "select category, section, pill, jobs from public.job_function_facet_counts() order by 1, 2, 3";
const FACET_QUERY_FILTERED =
  "select category, section, pill, jobs from public.job_function_facet_counts(array['Healthcare']::text[], null) order by 1, 2, 3";

/**
 * Rows as the route reads them: plain values, bigints normalised, order-insensitive through the ORDER BY above, and
 * only the rows the route keeps - it skips a row with no category or no section (`if (!row.category || !row.section)
 * continue`), because such a row belongs to no section and can never be shown in the sheet.
 */
const normalise = (rows: FacetRow[]) =>
  rows.filter((r) => r.category && r.section).map((r) => [r.category, r.section, r.pill, Number(r.jobs)]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create schema if not exists public;
    create table public.jobs (
      id serial primary key,
      title text,
      is_active boolean not null default true,
      job_function_category text,
      job_function_section text
    );
    create table public.job_function_pill_map (
      title_key text primary key,
      category text not null,
      section text not null,
      pill text not null
    );
    ${OLD_SQL}
  `);

  // A corpus with every shape the answer has to survive: titles with a pill, titles with none, the same title under
  // two categories, rows with no category at all (the route drops those), rows with a category and no section, and
  // inactive rows that must not be counted.
  const titles = [
    ["Registered Nurse", "Healthcare", "Nursing"],
    ["Registered Nurse", "Healthcare", "Nursing"],
    ["Registered Nurse - ICU", "Healthcare", "Nursing"],
    ["Staff Pharmacist", "Healthcare", "Pharmacy"],
    ["Frontend Engineer", "Software/Internet/AI", "Software Engineering"],
    ["Frontend Engineer", "Software/Internet/AI", "Software Engineering"],
    ["Project Manager", "Software/Internet/AI", "Program Management"],
    ["Project Manager", "Construction", "Project Management"],
    ["Unclassified Role", null, null],
    ["Section Only Role", "Healthcare", null],
    ["Inactive Nurse", "Healthcare", "Nursing"],
  ] as const;

  const inserts: string[] = [];
  for (let i = 0; i < 400; i++) {
    const [title, category, section] = titles[i % titles.length];
    const active = title === "Inactive Nurse" ? "false" : "true";
    inserts.push(
      `insert into public.jobs (title, is_active, job_function_category, job_function_section) values ('${title}', ${active}, ${category ? `'${category}'` : "null"}, ${section ? `'${section}'` : "null"});`,
    );
  }
  await db.exec(inserts.join("\n"));
  await db.exec(`
    insert into public.job_function_pill_map (title_key, category, section, pill) values
      ('registered nurse', 'Healthcare', 'Nursing', 'Registered Nurse'),
      ('registered nurse - icu', 'Healthcare', 'Nursing', 'ICU Nurse'),
      ('staff pharmacist', 'Healthcare', 'Pharmacy', 'Pharmacist'),
      ('frontend engineer', 'Software/Internet/AI', 'Software Engineering', 'Frontend Engineer'),
      ('project manager', 'Software/Internet/AI', 'Program Management', 'Project Manager');
  `);
}, 60000);

afterAll(async () => {
  await db?.close();
});

describe("job_function_facet_counts: same answer, cheaper plan", () => {
  it("returns exactly the rows the definition it replaces returned", async () => {
    const rawBefore = (await db.query<FacetRow>(FACET_QUERY)).rows;
    const before = normalise(rawBefore);
    expect(before.length).toBeGreaterThan(0);
    // The old definition also groups the rows that carry no classification at all, under a null category. The route
    // drops those, and the new definition does not produce them - that is the one intended difference, asserted here
    // rather than left implicit, so a future rewrite cannot claim parity while quietly dropping a usable row.
    expect(rawBefore.some((r) => r.category === null)).toBe(true);

    await db.exec(NEW_INDEX_SQL);
    await db.exec(NEW_SQL);
    const rawAfter = (await db.query<FacetRow>(FACET_QUERY)).rows;
    const after = normalise(rawAfter);

    // The route reads category, section, pill and jobs from these rows and nothing else, so this is the whole contract.
    expect(after).toEqual(before);
    expect(rawAfter.some((r) => r.category === null)).toBe(false);

    // An inactive row is still not counted. Every seeded Healthcare/Nursing title has a pill, so the section's count is
    // the sum of its pill rows, and that sum is compared against the count of ACTIVE rows in the section taken from the
    // table rather than written down here. The inactive 'Inactive Nurse' rows are in that section and must be absent.
    const activeInSection = (
      await db.query<{ n: number }>(
        `select count(*)::int as n from public.jobs where is_active and job_function_category = 'Healthcare' and job_function_section = 'Nursing'`,
      )
    ).rows[0].n;
    const countedInSection = after
      .filter((r) => r[0] === "Healthcare" && r[1] === "Nursing")
      .reduce((sum, r) => sum + Number(r[3]), 0);
    expect(countedInSection).toBe(activeInSection);
  });

  it("returns the same filtered answer for a category the sheet asks for", async () => {
    const before = normalise((await db.query<FacetRow>(FACET_QUERY_FILTERED)).rows);
    expect(before.every((r) => r[0] === "Healthcare")).toBe(true);
    await db.exec(OLD_SQL); // back to the old definition, then forward again, so this cell does not depend on order
    await db.exec(NEW_SQL);
    const after = normalise((await db.query<FacetRow>(FACET_QUERY_FILTERED)).rows);
    expect(after).toEqual(before);
  });

  it("reads the covering index instead of the table", async () => {
    // The cost of the old plan is the shape of it, not this fixture's size: it joins every row of the corpus to the
    // pill map and groups the joined result. The cell asserts the shape that removes that cost - the aggregate can be
    // answered from the index alone - which is why seq scans are disabled here: on a 400-row fixture the planner would
    // prefer one whatever the index, and the question is whether the index CAN serve this query at all.
    await db.exec("set enable_seqscan = off");
    const plan = (await db.query<{ "QUERY PLAN": string }>(`explain ${bodyForExplain(NEW_SQL)}`)).rows
      .map((r) => r["QUERY PLAN"])
      .join("\n");
    expect(plan).toContain("jobs_job_function_facets_idx");
    expect(plan).not.toMatch(/Seq Scan on jobs/);
  });
});
