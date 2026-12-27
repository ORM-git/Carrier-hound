/**
 * Row 75 score drift report. Offline CLI over files the owner saved; it makes no network call and writes no DB.
 *
 *   capture: turn a saved GET /api/jobs/recommended JSON response into drift snapshots
 *     npx tsx scripts/score-drift-report.ts capture --in resp.json --out snap.json --profile-key <label> --scorer-version <v> [--captured-at ISO]
 *   compare: pair two snapshot files by (jobKey, profileKey) and report drift (src/lib/eval/scoreDrift.ts)
 *     npx tsx scripts/score-drift-report.ts compare --before a.json --after b.json --tolerance <n> [--policy-version <v>]
 *
 * No defaults for the things that decide the result: --tolerance, --scorer-version and --profile-key are required.
 * A score delta with no differing recorded input is reported as reason "unknown", never as a cause.
 * Exit 0 always for a completed comparison (it reports, it does not gate); exit 2 for bad usage or input.
 */
import * as fs from "node:fs";
import { evaluateScoreDrift, type ScoreSnapshot } from "../src/lib/eval/scoreDrift";

export function snapshotsFromRecommended(resp: any, opts: { profileKey: string; scorerVersion: string; capturedAt: string; snapshotId: string }): ScoreSnapshot[] {
  const jobs: any[] = Array.isArray(resp?.jobs) ? resp.jobs : Array.isArray(resp?.data) ? resp.data : [];
  return jobs
    .filter((j) => j && typeof j.id === "string" && j.id.length > 0)
    .map((j) => ({
      snapshotId: opts.snapshotId,
      capturedAt: opts.capturedAt,
      jobKey: j.id,
      profileKey: opts.profileKey,
      score: typeof j.matchScore === "number" && Number.isFinite(j.matchScore) ? j.matchScore : null,
      scorerVersion: opts.scorerVersion,
      inputRevision: typeof j.scoreRevision === "string" && j.scoreRevision ? j.scoreRevision : null,
    }));
}

export function summarize(result: ReturnType<typeof evaluateScoreDrift>) {
  const count = (s: string) => result.records.filter((r) => r.status === s).length;
  const reasons: Record<string, number> = {};
  for (const r of result.records) if (r.status === "changed") for (const x of r.reasons) reasons[x.code] = (reasons[x.code] ?? 0) + 1;
  return { status: result.status, reason: result.reason, pairs: result.records.length, unchanged: count("unchanged"), changed: count("changed"), unknown: count("unknown"), conflicting: count("conflicting"), changedByReason: reasons };
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}
function fail(msg: string): never {
  console.error(msg);
  process.exit(2);
}

function main(argv: string[]) {
  const cmd = argv[2];
  if (cmd === "capture") {
    const inp = arg(argv, "--in"), out = arg(argv, "--out"), profileKey = arg(argv, "--profile-key"), scorerVersion = arg(argv, "--scorer-version");
    if (!inp || !out || !profileKey || !scorerVersion) fail("capture needs --in --out --profile-key --scorer-version");
    const capturedAt = arg(argv, "--captured-at") ?? new Date().toISOString();
    const snaps = snapshotsFromRecommended(JSON.parse(fs.readFileSync(inp, "utf8")), { profileKey, scorerVersion, capturedAt, snapshotId: `${profileKey}@${capturedAt}` });
    if (snaps.length === 0) fail("no jobs with an id in the response; nothing captured");
    fs.writeFileSync(out, JSON.stringify(snaps, null, 2));
    console.log(`captured ${snaps.length} snapshots (${snaps.filter((s) => s.score === null).length} without a numeric matchScore, ${snaps.filter((s) => s.inputRevision === null).length} without scoreRevision) -> ${out}`);
    return;
  }
  if (cmd === "compare") {
    const before = arg(argv, "--before"), after = arg(argv, "--after"), tol = arg(argv, "--tolerance");
    if (!before || !after || tol === undefined) fail("compare needs --before --after --tolerance");
    const scoreDeltaTolerance = Number(tol);
    const policyVersion = arg(argv, "--policy-version") ?? `cli-tolerance-${tol}`;
    const result = evaluateScoreDrift(JSON.parse(fs.readFileSync(before, "utf8")), JSON.parse(fs.readFileSync(after, "utf8")), { policyVersion, scoreDeltaTolerance });
    if (result.status === "invalid") fail(`invalid: ${result.reason}`);
    console.log(JSON.stringify(summarize(result), null, 2));
    for (const r of result.records.filter((x) => x.status === "changed").slice(0, 20)) console.log(`changed ${r.jobKey}: ${r.detail} reasons=${r.reasons.map((x) => x.code).join(",")}`);
    return;
  }
  fail("usage: score-drift-report.ts capture|compare ... (see file header)");
}

if (process.argv[1] && /score-drift-report\.ts$/.test(process.argv[1])) main(process.argv);
