/**
 * Offline guard (Database row 51, docs/connection-pooling.md): the app reaches Postgres only through
 * PostgREST (supabase-js / httpx). No wire-protocol driver dependency, import or DSN literal may appear in
 * runtime code, so no code can open direct 5432 sessions around the pooler.
 * Run: npx tsx scripts/test-no-direct-pg-connections.ts
 */
import * as fs from "fs";
import * as path from "path";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); } else { failed++; console.log(`FAIL ${name}`); }
}

const DRIVERS = ["pg", "pg-pool", "pg-native", "postgres", "postgres.js", "slonik", "knex", "typeorm", "sequelize", "mysql2", "psycopg", "psycopg2", "asyncpg"];
const ALLOWED_DEPS = new Set(["@electric-sql/pglite"]);

export function importsDriver(src: string): string | null {
  const names = DRIVERS.map((d) => d.replace(/[.]/g, "\\."));
  const re = new RegExp(`(?:from\\s+|require\\(\\s*|import\\(\\s*|import\\s+)["'](?:${names.join("|")})(?:/[^"']*)?["']`);
  const m = re.exec(src);
  if (m) return m[0];
  const py = /^\s*(?:import|from)\s+(?:psycopg2?|asyncpg|pg8000|sqlalchemy)\b/m.exec(src);
  return py ? py[0].trim() : null;
}
export function hasDsn(src: string): boolean {
  return /\bpostgres(?:ql)?:\/\/[^\s"'`)]+@/i.test(src);
}

check("detector flags a pg import", importsDriver(`import { Pool } from "pg";`) !== null);
check("detector flags a python psycopg import", importsDriver("import psycopg2\n") !== null);
check("detector flags require(postgres)", importsDriver(`const sql = require('postgres')`) !== null);
check("detector ignores pglite and supabase-js", importsDriver(`import { PGlite } from "@electric-sql/pglite"; import { createClient } from "@supabase/supabase-js";`) === null);
check("detector flags a DSN with credentials", hasDsn("postgresql://user:pw@db.host:5432/postgres"));
check("detector ignores a redaction regex", !hasDsn(".replace(/\\bpostgres(?:ql)?:\\/\\/\\S+/gi, '[redacted-dsn]')"));

const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
const badDeps = deps.filter((d) => DRIVERS.includes(d) && !ALLOWED_DEPS.has(d));
check(`package.json has no Postgres wire driver (${badDeps.join(", ") || "none"})`, badDeps.length === 0);

function walk(dir: string, out: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next" || e.name === "__pycache__") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|cjs|js|py)$/.test(e.name)) out.push(p);
  }
}
const isTest = (p: string) => /(^|\/)(__tests__|__fixtures__)\//.test(p) || /(^|\/)(test[-_][^/]*|[^/]*\.test\.[a-z]+|[^/]*_test\.py)$/.test(p) || /scripts\/eval\//.test(p);
const files: string[] = [];
walk("src", files);
walk("scripts", files);
const runtime = files.filter((f) => !isTest(f) && !f.endsWith("test-no-direct-pg-connections.ts"));
check("scanned a non-trivial runtime file set", runtime.length > 100);
const badImports = runtime.filter((f) => importsDriver(fs.readFileSync(f, "utf8")) !== null);
check(`no runtime file imports a Postgres wire driver (${badImports.join(", ") || "none"})`, badImports.length === 0);
const badDsn = runtime.filter((f) => hasDsn(fs.readFileSync(f, "utf8")));
check(`no runtime file embeds a postgres DSN with credentials (${badDsn.join(", ") || "none"})`, badDsn.length === 0);
check("docs/connection-pooling.md exists and names the guard", fs.existsSync("docs/connection-pooling.md") && fs.readFileSync("docs/connection-pooling.md", "utf8").includes("test-no-direct-pg-connections.ts"));

console.log(`\n[PASS-LOCAL] ${passed} pooling checks passed${failed ? `; ${failed} FAILED` : ""}\n`);
process.exit(failed ? 1 : 0);
