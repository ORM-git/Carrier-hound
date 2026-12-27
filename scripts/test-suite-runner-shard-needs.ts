/**
 * Guards the class behind the 20 Dec 2026 red shard, not only the instance.
 *
 * `selectShard` deals suites longest-first into buckets, so which shard a suite lands in changes whenever any suite is
 * added or removed ahead of it. Two suites read the static export in `out/` and can only run in the shard that builds
 * it. They used to reach it by arithmetic: the 20 Dec gate change added one suite, re-dealt the list, and moved both
 * into a shard with no build, where they hard-failed on a missing `out/` - two suites red, neither touched by the
 * patch, and the obvious reading was that the branch broke them.
 *
 * The instance was pinned by name. The class stays open until a suite can say what it needs and the deal respects it,
 * which is what this file checks: the declaration exists on every export reader, an unknown need cannot be smuggled in,
 * and adding a suite does not move an export reader out of the export shard.
 *
 * Run: npx tsx scripts/test-suite-runner-shard-needs.ts
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  EXPORT_READING_SUITES,
  SUITE_NEEDS,
  SUITES,
  needsExport,
  selectShard,
  type ShardSpec,
  type SuiteSpec,
} from "./suite-runner";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`); }
}

/** .github/workflows/ci.yml: shards 1 and 2 run no build, shard 3 builds the static export and runs it. */
const SHARDS = 3;
const EXPORT_SHARD = SHARDS;

function shardsHolding(list: readonly SuiteSpec[], name: string, total = SHARDS): number[] {
  const out: number[] = [];
  for (let index = 1; index <= total; index++) {
    const shard: ShardSpec = { index, total };
    if (selectShard([...list], shard).some((suite) => suite.name === name)) out.push(index);
  }
  return out;
}

const registered = SUITES as SuiteSpec[];

// 1. The pin is declared, not implied by a name list nobody maintains.
const undeclared = [...EXPORT_READING_SUITES].filter((name) => {
  const entry = registered.find((suite) => suite.name === name);
  return !entry || !(entry.needs ?? []).includes("export");
});
check('every suite that reads the export declares needs: ["export"]', undeclared.length === 0, undeclared.join(", "));

// 1b. The declaration is only half of it: a NEW suite that reads the repository's export has to be noticed before
// anyone remembers to add it to the set above, which is exactly the hole the 20 Dec change fell into. This scans each
// registered suite's source for the two shapes a reader of `out/` actually takes. The set stays the source of truth
// for anything subtler (a harness that serves the directory rather than reading a file from it); this catches the
// common shape, which is the one that broke.
const READS_REPO_EXPORT = [
  /(?:readFileSync|readdirSync|existsSync|createReadStream|statSync)\s*\(\s*[^)]*["'`]out\//,
  /path\.(?:join|resolve)\(\s*(?:ROOT|root|REPO_ROOT|repoRoot|process\.cwd\(\)|__dirname\s*,\s*["']\.\.["'])\s*,\s*["']out["']/,
];

function readsRepoExport(src: string): boolean {
  return READS_REPO_EXPORT.some((pattern) => pattern.test(src));
}

function undeclaredExportReaders(list: SuiteSpec[], readSource: (suite: SuiteSpec) => string): string[] {
  return list
    .filter((suite) => readsRepoExport(readSource(suite)) && !(suite.needs ?? []).includes("export"))
    .map((suite) => suite.name);
}

const REPO_ROOT = path.resolve(__dirname, "..");
// This file is the one source the scan must skip: it carries the synthetic fixtures below, which are themselves
// `readFileSync("out/...")`, so it would otherwise report itself as an undeclared reader.
const SELF = "scripts/test-suite-runner-shard-needs.ts";
const bySource = undeclaredExportReaders(
  registered.filter((suite) => suite.name !== SELF),
  (suite) => {
    const file = path.resolve(REPO_ROOT, suite.name);
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  }
);
check(
  'every suite whose source reads the repository export declares needs: ["export"]',
  bySource.length === 0,
  bySource.join(", ")
);

// The scan must fire on a reader, and stay quiet on the shapes that only look like one - a temp tree that happens to
// be called out/, and a comment that mentions out/.
const syntheticReader: SuiteSpec = {
  name: "scripts/test-zzz-reads-export.ts",
  command: "npx tsx scripts/test-zzz-reads-export.ts",
  classification: "offline",
};
check(
  "the source scan catches a reader that does not declare the need",
  undeclaredExportReaders([syntheticReader], () => `readFileSync("out/jobs.html")`).length === 1
);
check(
  "the source scan accepts a reader that declares it",
  undeclaredExportReaders([{ ...syntheticReader, needs: ["export"] }], () => `readFileSync("out/jobs.html")`).length === 0
);
check(
  "the source scan ignores a temp tree called out and a comment that mentions out/",
  undeclaredExportReaders(
    [syntheticReader],
    () => `// the harness serves out/ when the export exists\nconst chunks = path.join(tmp, "out", "_next");`
  ).length === 0
);

// 2. A typo in a need must not silently do nothing.
const unknown = registered.flatMap((suite) =>
  (suite.needs ?? []).filter((need) => !SUITE_NEEDS.includes(need)).map((need) => `${suite.name}:${need}`)
);
check("no suite declares a need the runner does not know", unknown.length === 0, unknown.join(", "));

// 3. Today's list puts every export reader in the export shard, and nowhere else.
for (const name of EXPORT_READING_SUITES) {
  const held = shardsHolding(registered, name);
  check(`${name} runs in the export shard and no other`, held.length === 1 && held[0] === EXPORT_SHARD, `found in ${held.join(",") || "no shard"}`);
}

// 4. The thing that actually broke: add a suite and the export readers must not move.
const synthetic: SuiteSpec = {
  name: "scripts/test-aaa-synthetic-heavy.ts",
  command: "npx tsx scripts/test-aaa-synthetic-heavy.ts",
  classification: "offline",
};
const grown = [...registered, synthetic];
for (const name of EXPORT_READING_SUITES) {
  const held = shardsHolding(grown, name);
  check(`adding a suite does not move ${name} out of the export shard`, held.length === 1 && held[0] === EXPORT_SHARD, `found in ${held.join(",") || "no shard"}`);
}

// 5. The deal still deals: every suite runs once, and the synthetic suite is placed rather than pinned.
const covered: string[] = [];
for (let index = 1; index <= SHARDS; index++) {
  covered.push(...selectShard(grown, { index, total: SHARDS }).map((suite) => suite.name));
}
const distinct = new Set(covered);
check(
  "every suite still runs exactly once across the shards",
  covered.length === grown.length && distinct.size === grown.length,
  `${covered.length} placed, ${distinct.size} distinct, ${grown.length} registered`
);
check("a suite with no export need is placed, not pinned", shardsHolding(grown, synthetic.name).length === 1);

// 6. The declaration is what pins it: a suite the name set has never heard of, declaring the need, goes to the export shard.
const declared: SuiteSpec = {
  name: "scripts/test-zzz-declared-export.ts",
  command: "npx tsx scripts/test-zzz-declared-export.ts",
  classification: "offline",
  needs: ["export"],
};
const held = shardsHolding([...registered, declared], declared.name);
check("a suite that only declares the need lands in the export shard", held.length === 1 && held[0] === EXPORT_SHARD, `found in ${held.join(",") || "no shard"}`);
check("needsExport reads the declaration", needsExport(declared) === true && needsExport(synthetic) === false);

// 7. The pin follows the shard count rather than a hardcoded 3.
const twoHeld = shardsHolding(registered, [...EXPORT_READING_SUITES][0], 2);
check("with two shards the export readers go to shard 2", twoHeld.length === 1 && twoHeld[0] === 2, `found in ${twoHeld.join(",") || "no shard"}`);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
