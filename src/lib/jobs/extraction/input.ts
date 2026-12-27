/**
 * Where the text the model read came from, recorded per row.
 *
 * A fill number that mixes truncated and untruncated inputs is not a number anybody can act on. Measured 22 Dec on
 * the 500-row pilot: 99 of the 229 rows that produced no claim were bodies cut at 4,000 characters, and on both of
 * those checked against the live page the requirements block sat past the cut. So each row carries the source of the
 * text the model saw.
 *
 * - ingest_full     the adapter's untruncated body, read inside ingest before cleanAndTruncateDescription runs.
 * - stored_text     job_descriptions.description_text, which cleanAndTruncateDescription caps at 4,000.
 * - refetched_page  the posting page, fetched in full because no usable stored text existed.
 */
export type InputSource = "ingest_full" | "stored_text" | "refetched_page";

export interface InputProvenance {
  input_source: InputSource;
  input_chars: number;
  truncated: boolean;
  /** 'ellipsis_at_cap' when the body ends in the marker cleanAndTruncateDescription appends. */
  truncation: "ellipsis_at_cap" | "none";
}

/** The marker cleanAndTruncateDescription appends when it cuts (scripts/utils/sanitizer.ts). */
const TRUNCATION_MARKER = "...";

/**
 * A cut body is at most DESCRIPTION_STORE_CHARS (scripts/utils/sanitizer.ts, 16,000), and cleanAndTruncateDescription
 * cuts after stripping, so the test belongs on the stored string rather than on the text the model read: a row that is
 * 57% markup was 4,000 characters raw and 1,733 characters once stripped (job 4b5c2b51), and a length test on the
 * stripped text called that row whole when it had been cut. Under the old 4,000 cap the measured cut rows sat at 3,927
 * and 3,944, so the floor was 3,900: the cap less the 100 characters a trailing trim can take. It follows the cap, and
 * scripts/test-extraction-contract.ts fails if the two drift apart. A posting that genuinely ends in "..." and is
 * longer than the floor would be labelled truncated when it is not: the flag describes the row, it never causes one to
 * be discarded or re-run.
 */
export const CUT_FLOOR = 15_900;

export function describeInput(text: string, source: InputSource, rawStored?: string | null): InputProvenance {
  const chars = text.length;
  const candidate = rawStored ?? text;
  const looksCut = candidate.length >= CUT_FLOOR && candidate.trimEnd().endsWith(TRUNCATION_MARKER);
  // Ingest reads the adapter's own text and a re-fetch reads the whole page, so neither can carry the cap's marker.
  const truncated = source === "stored_text" && looksCut;
  return {
    input_source: source,
    input_chars: chars,
    truncated,
    truncation: truncated ? "ellipsis_at_cap" : "none",
  };
}
