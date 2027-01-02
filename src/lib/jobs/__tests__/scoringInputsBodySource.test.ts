/**
 * Row 277 (2 Jan 2027): the backfill that fills scoring_inputs read the body only from job_descriptions and its select
 * on jobs never asked for the column, so 35,538 live rows whose text sits only in jobs.description counted as "no
 * description" and kept their derived value empty. The choice now has one name, and these cells pin both directions:
 * the stored table wins when it has anything to say, and the column answers when the table has nothing.
 */
import { describe, expect, it } from "vitest";
import { bodyTextForScoring } from "../scoringInputs";

describe("which body the scorer is fed (row 277)", () => {
  it("takes the stored table's text when it has some", () => {
    expect(bodyTextForScoring("Stored in job_descriptions.", "A stub in the column.")).toBe("Stored in job_descriptions.");
  });

  it("falls back to the job's own column when the table has no text for the row", () => {
    expect(bodyTextForScoring(null, "The full body, written by the ingest into the column.")).toBe(
      "The full body, written by the ingest into the column."
    );
    expect(bodyTextForScoring("   ", "The full body.")).toBe("The full body.");
  });

  it("answers empty text only when neither place has any", () => {
    expect(bodyTextForScoring(null, null)).toBe("");
    expect(bodyTextForScoring("", "  ")).toBe("");
  });
});
