// Row 75: print (default) or rewrite (--write) the golden corpus expected rows with the current scorer and
// MATCH_SCORE_VERSION. Run --write ONLY together with a MATCH_SCORE_VERSION bump. Offline; no network, no DB.
import * as fs from "node:fs";
import { computeGolden, diffGolden, type GoldenCorpus } from "../src/lib/eval/goldenScoreCorpus";
import { MATCH_SCORE_VERSION } from "../src/lib/matcher/scoring";

const FILE = "src/lib/eval/__fixtures__/golden-score-corpus.json";
const c: GoldenCorpus = JSON.parse(fs.readFileSync(FILE, "utf8"));
const actual = computeGolden(c);
const diff = diffGolden(c.expected, actual);
console.log(diff.length ? diff.join("\n") : "no drift");
if (process.argv.includes("--write")) {
  fs.writeFileSync(FILE, JSON.stringify({ ...c, scoreVersion: MATCH_SCORE_VERSION, expected: actual }, null, 2) + "\n");
  console.log(`wrote ${actual.length} rows at MATCH_SCORE_VERSION ${MATCH_SCORE_VERSION}`);
}
