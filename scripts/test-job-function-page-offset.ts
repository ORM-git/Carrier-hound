/**
 * A bare page number on the bounded job-function relation (26 Dec 2026).
 *
 * Why it exists: the bounded path sets `queryShape = "relation-bounded"` and returns the function's page as it comes -
 * no outer ORDER BY, no outer LIMIT, and no outer RANGE. The page therefore has to travel as an argument, and it did
 * not: the call passed `p_offset: anchorOffset`, which is 0 for every window read (only the ladder's continuation sets
 * an anchor, and that is a different call site). So page 2 of a date-ordered pill pick answered page 1.
 *
 * Measured on build 7b62d9dbf38e, 26 Dec 2026:
 *   ?jobFunctionPill=Backend Engineer&sortBy=date&limit=25          -> 25 rows
 *   the same URL with &page=2                                       -> the SAME 25 rows, 25 of 25 ids identical
 *
 * A repeated page is worse than the 503 it replaced: the reader sees a list that looks like data and cannot tell that
 * the position was dropped. Nothing else on this route regressed, which is why a cell has to say it.
 *
 * Offline only: no database, no network.
 * Run: npx tsx scripts/test-job-function-page-offset.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) return;
  failures += 1;
  console.error(`✗ ${name}${detail === undefined ? "" : `\n    ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

const route = fs.readFileSync(path.join(here, "..", "src", "app", "api", "jobs", "search", "route.ts"), "utf8");
const sql = fs.readFileSync(
  path.join(here, "..", "supabase", "migrations", "20261226a_job_function_filter_rpc_bounded.sql"),
  "utf8"
);

// The offset the call is given is the page's own position when the request carries a page number and no cursor, and
// the anchor's when it carries a cursor.
check(
  "a bare page number hands its offset to the function",
  /const barePageOffset = page > 1 && !cursorParam && winFrom > 0 \? winFrom : anchorOffset;/.test(route),
  "the bounded path applies no outer RANGE, so a page number the function is not told about is a page-one repeat"
);

check(
  "and the bounded call is the one that passes it",
  /p_offset:\s*barePageOffset/.test(route),
  "computing the offset and passing the old value is the same defect with a longer name"
);

// A cursor read has already moved the position; offsetting it again would skip a page. The guard is `!cursorParam`
// inside the expression above, and this pins the reason it is there.
check(
  "a cursor read is not offset twice",
  /page > 1 && !cursorParam && winFrom > 0 \? winFrom : anchorOffset/.test(route),
  "anchorOffset is the ladder's position below an anchor; a cursor page that also offset by winFrom would skip a page"
);

// The function must honour the offset it is handed, or the argument is decoration.
check(
  "and the function applies the offset it is given",
  /OFFSET GREATEST\(COALESCE\(p_offset, 0\), 0\)/.test(sql),
  "the migration has to consume p_offset; a route that passes it to a function that ignores it is the repeat again"
);

console.log(`${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
