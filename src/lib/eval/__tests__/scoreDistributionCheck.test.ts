import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { scoreJobRecommendation } from "../../jobs/recommendations";
import { describe, expect, it, vi } from "vitest";
import corpus from "../__fixtures__/golden-score-corpus.json";
import { compare, distribution, DRIFT_SAMPLE_SIZE, DRIFT_TOLERANCES, GOLDEN_BASELINE_PATH, goldenBaseline, LIVE_BASELINE_PATH, profileDistributions, readLiveBaseline } from "../../../../scripts/score-distribution-check";

vi.setConfig({ testTimeout: 30000 });
const SQL = readFileSync("docs/proposed/row75_score_distribution.READONLY.sql", "utf8");
const TOL = DRIFT_TOLERANCES;

describe("row 75: distribution maths and the pass/fail rule", () => {
  it("count per label, mean and percentiles", () => {
    const d = distribution([10, 40, 60, 80, 90]);
    expect(d).toEqual({ n: 5, mean: 56, p10: 10, p50: 60, p90: 90, labels: { high: 2, good: 1, moderate: 1, low: 1 } });
  });
  it("identical distributions PASS; a mean shift beyond tolerance FAILs with the numbers", () => {
    const base = distribution([10, 40, 60, 80, 90]);
    expect(compare(base, base, TOL)).toEqual([]);
    const fails = compare(base, distribution([14, 44, 64, 84, 94]), TOL);
    expect(fails[0]).toBe("mean 56 -> 60");
  });
  it("a label share move beyond tolerance FAILs even when mean and p50 hold", () => {
    const base = distribution([...Array(50).fill(74), ...Array(50).fill(76)]);
    const cur = distribution([...Array(40).fill(74), ...Array(60).fill(76)]);
    expect(compare(base, cur, TOL)).toEqual(["high share 50.0% -> 60.0%", "good share 50.0% -> 40.0%"]);
  });
  it("an empty sample never passes", () => {
    expect(compare(distribution([1]), distribution([]), TOL)).toEqual(["empty sample"]);
  });
});

describe("row 75: the owner SQL is SELECT-only and its output feeds the checker (PGlite)", () => {
  it("no writes or DDL in the pack", () => {
    const code = SQL.replace(/--.*$/gm, "");
    expect(code).not.toMatch(/\b(insert|update|delete|create|alter|drop|truncate|grant)\b/i);
  });
  it("runs on a jobs table and yields a sample the checker scores per golden profile", async () => {
    const db = new PGlite();
    await db.exec(`CREATE TABLE public.jobs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text, company text, location text, remote boolean,
      remote_scope text, remote_eligibility text, job_type text, category text, country text, country_code text, posted_at timestamptz,
      created_at timestamptz DEFAULT now(), first_seen_at timestamptz, description text, skills text[], salary_text text, status text, is_active boolean);`);
    for (const j of corpus.jobs) {
      await db.query(`INSERT INTO public.jobs (title, company, location, remote, remote_scope, job_type, category, country_code, posted_at, description, skills, status, is_active)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'active',true)`, [j.title, j.company, j.location, j.remote, j.remote_scope, j.job_type, j.category, j.country_code, j.posted_at, j.description, j.skills]);
    }
    await db.query(`INSERT INTO public.jobs (title, status, is_active) VALUES ('Closed role', 'closed', false)`);
    const r = await db.query<{ sample: { captured_at: string; jobs: unknown[] } }>(SQL);
    expect(r.rows).toHaveLength(1);
    const sample = r.rows[0].sample;
    expect(sample.jobs).toHaveLength(corpus.jobs.length); // inactive job excluded
    const d = profileDistributions(sample as { captured_at: string; jobs: any[] });
    expect(Object.keys(d)).toEqual(corpus.profiles.map((p) => p.key));
    for (const x of Object.values(d)) expect(x.n).toBe(corpus.jobs.length);
    expect(compare(d["fe-senior-remote"], d["fe-senior-remote"], TOL)).toEqual([]);
    await db.close();
  });
});

describe("row 75: final tolerances and committed baselines (owner decision for #1151, 4 Dec)", () => {
  it("tolerances are final constants: mean +-3, median +-5, label share +-5 points; sample 2000 = the SQL LIMIT", () => {
    expect(DRIFT_TOLERANCES).toEqual({ mean: 3, p50: 5, share: 5 });
    expect(Object.isFrozen(DRIFT_TOLERANCES)).toBe(true);
    expect(DRIFT_SAMPLE_SIZE).toBe(2000);
    expect(SQL).toContain(`LIMIT ${DRIFT_SAMPLE_SIZE}`);
    expect(readFileSync("scripts/score-distribution-check.ts", "utf8")).not.toMatch(/--mean-tol|PROPOSED|tolerances are required/);
  });
  it("the committed golden baseline equals the current scorer's output (drift here = scorer change)", () => {
    expect(JSON.parse(readFileSync(GOLDEN_BASELINE_PATH, "utf8"))).toEqual(JSON.parse(JSON.stringify(goldenBaseline())));
  });
  it("the distributions are scored through goldenAnswers, not the raw profile answers", () => {
    // The raw-answers door scores every pair 0 (the corpus profiles carry their resume as a CandidateProfile, and the
    // scorer reads a resumeProfile). Scored that way the committed baseline was four all-zero distributions and this
    // gate compared zeros with zeros, so a change to what the scorer reads could not move it. Guard the door, not just
    // the file: a revert to p.answers puts the first mean back at 0.
    const d = profileDistributions({ captured_at: "2026-12-21T00:00:00Z", jobs: corpus.jobs });
    expect(d["fe-senior-remote"].mean).toBeGreaterThan(20);
    const raw = corpus.profiles.map((p) => distribution(corpus.jobs.map((j) => scoreJobRecommendation(j, p.answers as any, Date.parse("2026-12-21T00:00:00Z")).score)));
    expect(raw.every((x) => x.mean === 0)).toBe(true);
  });
  it("baselines hold distributions only: no job ids, titles, descriptions or profile answers", () => {
    const text = readFileSync(GOLDEN_BASELINE_PATH, "utf8");
    for (const j of corpus.jobs) { if (j.id) expect(text).not.toContain(j.id); if (j.title) expect(text).not.toContain(j.title); }
    expect(Object.keys(JSON.parse(text))).toEqual(["scoreVersion", "captured_at", "dists"]);
  });
  it("a missing live baseline fails clearly, naming the SQL and the save command", () => {
    const r = readLiveBaseline(join(mkdtempSync(join(tmpdir(), "row75-")), "nope.json"));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toMatch(/^FAIL: live score baseline is missing/);
      expect(r.message).toContain("row75_score_distribution.READONLY.sql");
      expect(r.message).toContain(`--save-baseline ${LIVE_BASELINE_PATH}`);
    }
  });
  it("an empty or broken live baseline also fails; a saved one is read", () => {
    const dir = mkdtempSync(join(tmpdir(), "row75-"));
    writeFileSync(join(dir, "empty.json"), JSON.stringify({ dists: {} }));
    writeFileSync(join(dir, "broken.json"), "{");
    writeFileSync(join(dir, "ok.json"), JSON.stringify(goldenBaseline()));
    expect(readLiveBaseline(join(dir, "empty.json")).ok).toBe(false);
    expect(readLiveBaseline(join(dir, "broken.json")).ok).toBe(false);
    expect(readLiveBaseline(join(dir, "ok.json")).ok).toBe(true);
  });
});
