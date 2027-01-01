import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { scoringInputsForLateBody, SCORING_INPUTS_VERSION } from "../scoringInputs";

/**
 * Row 506 (1 Jan 2027): the two Oracle backfill passes write a body into `job_descriptions` and never derive
 * `scoring_inputs`, so the row keeps the value it froze from the teaser it was stored with - or no value at all - and
 * the scorer reads that stored value over the body the pass just wrote. The ingest has the settle step for exactly this
 * case (fillMissingScoringInputs, scripts/ingest.ts), and the generic backfill carries it (backfill-source-descriptions
 * .ts); these two passes were the gap.
 *
 * The first case is the rule the passes now call, on the shape the thin pass actually meets: a value derived from a
 * 22-character snippet, and a 3,999-character body that states a requirement. The second is the wiring: both scripts
 * call the shared function rather than a local copy, and write what it returns to `jobs.scoring_inputs` after the
 * `job_descriptions` write. Neither case passes on the build before this change.
 */
const TEASER = "Apply on company site"; // 22 characters, the ecwr-cx_1-17890 stored text measured on 22 Dec.
const BODY = [
  "Senior Backend Engineer, Payments Platform",
  "",
  "You will own the services that move money between accounts and reconcile them nightly.",
  "Requirements: 5+ years of professional software engineering experience, strong Python and PostgreSQL,",
  "experience with event-driven systems and a track record of running services in production.",
  "You will work with our risk team on authorisation paths and with data on reconciliation.",
].join("\n");

function source(file: string): string {
  return readFileSync(path.resolve(process.cwd(), "scripts", file), "utf8");
}

describe("the late-body rule on a row stored from a teaser", () => {
  it("derives a value from the body that replaced the teaser, and stamps the body length it used", () => {
    const frozenFromTeaser = {
      v: SCORING_INPUTS_VERSION,
      skills: [],
      requiredYearsMin: null,
      from: TEASER.length,
    };
    const write = scoringInputsForLateBody(frozenFromTeaser, {
      title: "Senior Backend Engineer",
      description: BODY,
      category: "engineering",
    });
    expect(write.scoring_inputs).toBeDefined();
    expect(write.scoring_inputs?.from).toBe(BODY.trim().length);
    expect(write.scoring_inputs?.requiredYearsMin).toBe(5);
  });

  it("negative control: the same row left as it was stored says nothing, which is the value the scorer read", () => {
    expect(scoringInputsForLateBody(null, { title: "Senior Backend Engineer", description: TEASER, category: "engineering" })).toEqual({});
  });
});

describe("both Oracle passes settle the score's inputs after the body write", () => {
  // The carry is asserted per file, not once for both: the descriptions script's first cut read the two columns and
  // then built its row literal without them, so the guard saw undefined on every row and the pass would have looked
  // like it applied the freeze rule while recomputing everything.
  const CARRY: Record<string, string> = {
    "backfill-oracle-thin.ts": "scoringInputs: r.scoring_inputs",
    "backfill-oracle-descriptions.ts": "scoring_inputs: r.scoring_inputs",
  };
  for (const file of ["backfill-oracle-thin.ts", "backfill-oracle-descriptions.ts"]) {
    it(`${file} carries the stored value into its row, not only into its select`, () => {
      expect(source(file)).toContain(CARRY[file]);
    });

    it(`${file} calls the shared rule and writes its result to jobs.scoring_inputs`, () => {
      const text = source(file);
      expect(text).toContain("from '../src/lib/jobs/scoringInputs'");
      const call = text.indexOf("scoringInputsForLateBody(");
      expect(call).toBeGreaterThan(-1);
      // After the body is written, not before: the guard reads the body that landed.
      const bodyWrite = Math.max(text.indexOf("from('job_descriptions')"), text.indexOf(".from('job_descriptions')"));
      expect(bodyWrite).toBeGreaterThan(-1);
      expect(call).toBeGreaterThan(bodyWrite);
      // The descriptions script builds a patch object and assigns to it; the thin script writes the field
      // directly. Assert the form each one actually uses rather than forcing the code to match a text search.
      const writes = file === "backfill-oracle-descriptions.ts"
        ? "patch.scoring_inputs = late.scoring_inputs"
        : "scoring_inputs: late.scoring_inputs";
      expect(text).toContain(writes);
      // No local copy of the rule: one predicate for every writer, which is the whole point of the shared module.
      expect(text).not.toContain("function needsScoringInputsDerivation");
      expect(text).not.toContain("function shouldRederiveScoringInputs");
    });
  }
});
