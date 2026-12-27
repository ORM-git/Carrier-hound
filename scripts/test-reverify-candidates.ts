/**
 * Offline test for scripts/reverify-ats-candidates.ts. Run: npx tsx scripts/test-reverify-ats-candidates.ts
 *
 * Every cell here exists because the alternative costs a board: wiring something that answers nothing, retiring
 * something that answered 403, or reporting the same wave twice.
 */
import assert from "assert";
import { probeUrl, postingsIn, verdictFor, planWave, configEntry, nextCandidateFile, probeOne, wiredKeys, isWired, type ProbeResult, type Candidate } from "./reverify-ats-candidates";

const r = (ats: string, token: string, verdict: ProbeResult["verdict"], postings: number | null = null, httpStatus: number | null = 200): ProbeResult =>
  ({ ats, token, verdict, postings, httpStatus });

(async () => {
  // ---- The verdict rules ------------------------------------------------------------------------------
  assert.strictEqual(verdictFor(200, 3), "live", "a board answering with postings is live");
  assert.strictEqual(verdictFor(200, 0), "empty", "a board answering with none is empty, not dead");
  assert.strictEqual(verdictFor(200, -1), "error", "an unreadable body is an error, never empty");
  assert.strictEqual(verdictFor(404, null), "dead", "404 is dead");
  assert.strictEqual(verdictFor(410, null), "dead", "410 is dead");
  assert.strictEqual(verdictFor(403, null), "blocked", "403 is a block, never a death");
  assert.strictEqual(verdictFor(406, null), "blocked", "406 is a block");
  assert.strictEqual(verdictFor(429, null), "blocked", "429 is a block");
  assert.strictEqual(verdictFor(500, null), "error", "a server error is not a death either");

  // ---- Provider shapes --------------------------------------------------------------------------------
  assert.strictEqual(postingsIn("greenhouse", { jobs: [1, 2] }), 2);
  assert.strictEqual(postingsIn("lever", [{}, {}, {}]), 3);
  assert.strictEqual(postingsIn("smartrecruiters", { content: [1] }), 1);
  assert.strictEqual(postingsIn("bamboohr", { result: [1, 2, 3] }), 3);
  assert.strictEqual(postingsIn("ashby", { notAJobList: [] }), -1, "an unknown shape is not zero postings");
  assert.ok(probeUrl("greenhouse", "acme")!.includes("boards-api.greenhouse.io"));
  assert.strictEqual(probeUrl("keka", "acme"), null, "an unsupported provider has no probe, rather than a guessed URL");

  // ---- What a wave wires, and what it refuses to wire --------------------------------------------------
  const results: ProbeResult[] = [
    r("greenhouse", "alive", "live", 4),
    r("greenhouse", "quiet", "empty", 0),
    r("greenhouse", "gone", "dead"),
    r("greenhouse", "walled", "blocked"),
    r("greenhouse", "broken", "error"),
    r("keka", "unshaped", "unsupported"),
    r("greenhouse", "already", "live", 2),
  ];
  const plan = planWave(results, new Set(["greenhouse-already"]));
  assert.deepStrictEqual(plan.toWire.map((x) => x.token), ["alive"], "only live and unwired boards are wired");
  assert.deepStrictEqual(plan.empty.map((x) => x.token), ["quiet"]);
  assert.deepStrictEqual(plan.dead.map((x) => x.token), ["gone"]);
  assert.deepStrictEqual(plan.blocked.map((x) => x.token), ["walled"], "a blocked board is reported, not wired and not dropped");
  assert.deepStrictEqual(plan.errored.map((x) => x.token), ["broken"]);
  assert.deepStrictEqual(plan.unsupported.map((x) => x.token), ["unshaped"]);

  // A wired board is recognised by its id OR by type:target, because the config uses both shapes (`api-arbeitnow`
  // is type `arbeitnow` with a URL target). Matching on the id alone re-probes wired boards and can wire them twice.
  {
    const cfg = [
      { id: "greenhouse-already", type: "greenhouse", target: "already" },
      { id: "api-arbeitnow", type: "arbeitnow", target: "https://www.arbeitnow.com/api/job-board-api" },
      { id: "odd-id", type: "greenhouse", target: "oddlywired" },
    ];
    const keys = wiredKeys(cfg);
    assert.strictEqual(isWired("greenhouse", "already", keys), true, "an id-shaped board is recognised");
    assert.strictEqual(isWired("greenhouse", "oddlywired", keys), true, "a board whose id does not follow the convention is still recognised");
    assert.strictEqual(isWired("greenhouse", "nope", keys), false);
    const p2 = planWave([r("greenhouse", "oddlywired", "live", 3)], keys);
    assert.strictEqual(p2.toWire.length, 0, "a wired board is never queued for wiring a second time");
  }

  // Re-running with the same probes and the board now wired must wire nothing: a wave is not additive on repeat.
  const second = planWave(results, new Set(["greenhouse-already", "greenhouse-alive"]));
  assert.strictEqual(second.toWire.length, 0, "a second run with nothing changed wires nothing");

  // ---- Config entry shape -------------------------------------------------------------------------------
  const entry = configEntry(r("greenhouse", "AlphaSights", "live", 17), "AlphaSights Campus Recruiting");
  assert.deepStrictEqual(entry, { id: "greenhouse-alphasights", name: "AlphaSights Campus Recruiting", type: "greenhouse", target: "alphasights", enabled: true });
  const noName = configEntry(r("ashby", "115ventures", "live", 2), null);
  assert.strictEqual(noName.name, "115ventures", "a missing company name falls back to the token, not to an empty name");

  // ---- The candidate file after a wave -------------------------------------------------------------------
  const candidates: Candidate[] = [
    { ats: "greenhouse", token: "alive", company: "Alive", job_count: 1, verified_at: "2026-10-28" },
    { ats: "greenhouse", token: "quiet", company: "Quiet", job_count: 3, verified_at: "2026-10-28" },
    { ats: "greenhouse", token: "gone", company: "Gone", job_count: 5, verified_at: "2026-10-28" },
    { ats: "greenhouse", token: "walled", company: "Walled", job_count: 2, verified_at: "2026-10-28" },
    { ats: "greenhouse", token: "untouched", company: "Untouched", job_count: 7, verified_at: "2026-10-28" },
  ];
  const next = nextCandidateFile(candidates, results, "2026-12-26T00:00:00.000Z");
  const byToken = new Map(next.map((c) => [c.token, c]));
  assert.strictEqual(byToken.has("gone"), false, "a dead board is dropped from the candidate file");
  assert.strictEqual(byToken.get("alive")!.job_count, 4, "a live board carries its new count");
  assert.strictEqual(byToken.get("alive")!.verified_at, "2026-12-26T00:00:00.000Z", "and its new verification date");
  assert.strictEqual(byToken.get("quiet")!.job_count, 0, "an empty board is KEPT with zero, so it can come back");
  assert.strictEqual(byToken.get("walled")!.job_count, 2, "a blocked board keeps its old count: a block proves nothing about the board");
  assert.strictEqual(byToken.get("untouched")!.job_count, 7, "a board that was not probed is untouched");

  // ---- probeOne: the block/death distinction, end to end -------------------------------------------------
  const dead = await probeOne({ ats: "greenhouse", token: "gone" }, { fetchPostings: async () => ({ status: 404, body: null }) });
  assert.strictEqual(dead.verdict, "dead");
  const walled = await probeOne({ ats: "greenhouse", token: "walled" }, { fetchPostings: async () => ({ status: 403, body: null }) });
  assert.strictEqual(walled.verdict, "blocked", "a 403 through the real probe path is a block");
  const live = await probeOne({ ats: "greenhouse", token: "alive" }, { fetchPostings: async () => ({ status: 200, body: { jobs: [{}, {}] } }) });
  assert.strictEqual(live.verdict, "live");
  assert.strictEqual(live.postings, 2);
  const html = await probeOne({ ats: "greenhouse", token: "weird" }, { fetchPostings: async () => ({ status: 200, body: null }) });
  assert.strictEqual(html.verdict, "error", "a 200 with an unreadable body is not an empty board");

  // Lever's EU fallback: the global host 404s, the EU host answers.
  const calls: string[] = [];
  const lever = await probeOne(
    { ats: "lever", token: "euonly" },
    {
      sleep: async () => {},
      fetchPostings: async (url: string) => {
        calls.push(url);
        return url.includes("api.eu.lever.co") ? { status: 200, body: [{}, {}] } : { status: 404, body: null };
      },
    }
  );
  assert.strictEqual(calls.length, 2, "the EU host is tried once after a global 404");
  assert.strictEqual(lever.verdict, "live");
  assert.strictEqual(lever.postings, 2);

  console.log("reverify-ats-candidates test: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
