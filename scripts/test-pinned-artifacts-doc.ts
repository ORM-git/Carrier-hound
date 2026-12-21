/**
 * docs/ci-pinned-artifacts.md has to stay true.
 *
 * The drift inventory used to live in a message and in people's heads: which files are pinned, which check reads them,
 * and what command regenerates each one. That is exactly the knowledge that goes stale silently, so the page exists in
 * the repo and this check keeps it honest in both directions:
 *
 *   1. every path the page names exists on disk (a rename or a deletion leaves the map pointing at nothing);
 *   2. every pinned artefact in the tree, and every config-drift covered file, is named on the page (a new baseline
 *      landing without a row is how the next person ends up not knowing it is pinned or how to regenerate it).
 *
 * "Pinned artefact" here means a committed file whose copy a check compares (any *.baseline.json, a *.generated.sql, a
 * docs/baselines/*.json, a budgets/*.json, coverage-thresholds.json) plus every file whose sha256 sits in
 * scripts/config-drift-baseline.json. Cheap by construction: filesystem plus one JSON read, no network, no build.
 *
 * Usage: npx tsx scripts/test-pinned-artifacts-doc.ts
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const DOC_REL = "docs/ci-pinned-artifacts.md";
const DOC = path.join(ROOT, DOC_REL);
const CONFIG_DRIFT_BASELINE = path.join(ROOT, "scripts", "config-drift-baseline.json");

const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "out", "coverage", "dist", ".turbo", ".vercel", "tmp", ".cache"]);
const PATH_EXTENSIONS = [".json", ".sql", ".toml", ".mjs", ".cjs", ".ts", ".tsx", ".yml", ".yaml", ".md"];

/** Basenames and directories that make a committed file a pinned artefact. */
export function isPinnedArtefact(rel: string): boolean {
  const base = path.basename(rel);
  // Any committed file named *baseline.json: .eslint-baseline.json, scripts/config-drift-baseline.json,
  // scripts/config/dead-targets-baseline.json, scripts/typecheck-baseline.json, security/audit-baseline.json.
  if (base.endsWith("baseline.json")) return true;
  if (base.endsWith(".generated.sql")) return true;
  if (rel === "coverage-thresholds.json") return true;
  if (/^budgets\/[^/]+\.json$/.test(rel)) return true;
  if (/^docs\/baselines\/[^/]+\.json$/.test(rel)) return true;
  return false;
}

function walk(rel: string, out: string[] = []): string[] {
  const abs = path.join(ROOT, rel);
  let entries: string[];
  try {
    entries = readdirSync(abs);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const childRel = rel ? `${rel}/${name}` : name;
    let st;
    try {
      st = statSync(path.join(ROOT, childRel));
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(childRel, out);
    else if (st.isFile()) out.push(childRel);
  }
  return out;
}

/**
 * Every backticked token on the page that reads as a repo path. A token with whitespace is a command, not a path, so
 * it is skipped: the page shows regenerate commands inline and those must not be existence-checked.
 */
export function namedPaths(text: string): string[] {
  const tokens = [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim());
  const paths = tokens.filter((t) => t.length > 0 && !/\s/.test(t) && (t.includes("/") || PATH_EXTENSIONS.some((e) => t.endsWith(e))));
  return [...new Set(paths)].sort();
}

function configDriftFiles(): string[] {
  const parsed = JSON.parse(readFileSync(CONFIG_DRIFT_BASELINE, "utf8")) as { files?: Record<string, string> };
  return Object.keys(parsed.files ?? {});
}

function main(): number {
  if (!existsSync(DOC)) {
    console.error(`FAIL: ${DOC_REL} is missing; it is the map of every pinned artefact in this repo.`);
    return 1;
  }
  const named = namedPaths(readFileSync(DOC, "utf8"));
  const missingOnDisk = named.filter((p) => !existsSync(path.join(ROOT, p)));

  const pinned = new Set<string>(walk("").filter(isPinnedArtefact));
  for (const f of configDriftFiles()) pinned.add(f);
  const namedSet = new Set(named);
  const unnamed = [...pinned].filter((p) => !namedSet.has(p)).sort();

  if (missingOnDisk.length > 0) {
    console.error(`FAIL: ${DOC_REL} names ${missingOnDisk.length} path(s) that do not exist:`);
    for (const p of missingOnDisk) console.error(`  - ${p}`);
    console.error("Either the file moved and the row needs updating, or the row is stale and should go.");
  }
  if (unnamed.length > 0) {
    console.error(`FAIL: ${unnamed.length} pinned artefact(s) exist but are not named in ${DOC_REL}:`);
    for (const p of unnamed) console.error(`  - ${p}`);
    console.error("Add a row: what it pins, which check reads it, and the command that regenerates it.");
  }
  if (missingOnDisk.length > 0 || unnamed.length > 0) return 1;

  console.log(
    `PASS: ${DOC_REL} names ${named.length} paths, all of which exist, and covers all ${pinned.size} pinned artefacts ` +
      `(${configDriftFiles().length} of them via config drift).`,
  );
  return 0;
}

if (typeof process !== "undefined" && process.argv[1] && process.argv[1].endsWith("test-pinned-artifacts-doc.ts")) {
  process.exit(main());
}
