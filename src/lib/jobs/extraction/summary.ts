/**
 * The summary's length is held here, not in the prompt.
 *
 * Measured 22 Dec on the 500-row pilot with four small models and gpt-oss-120b: every one ignored a character
 * limit written into the prompt. Against a 217-315 target the share of rows in range was 2-25%, and the medians
 * ran from 153 to 524 characters. The instruction bought nothing and the rows it broke were otherwise correct.
 * So the prompt asks for two or three sentences and this function holds the ceiling.
 *
 * Trimming only fixes a summary that is too long. A summary that is too short cannot be padded here without
 * inventing text, so it is left as written and the caller can count it.
 */
export const SUMMARY_MAX_CHARS = 315;

/**
 * Applies the ceiling to a payload, before validation.
 *
 * The first cut of this change trimmed at write time, which is after `validateExtraction` has already rejected a
 * summary over 315 characters: the repair could never fire on the rows that needed it. A repair that runs after the
 * gate is decoration. So the trim belongs in the same normalisation step as the evidence location, where the row is
 * made writable and then judged.
 */
export function trimSummaryInPayload(payload: unknown): { payload: unknown; trimmed: boolean } {
  if (typeof payload !== "object" || payload === null) return { payload, trimmed: false };
  const root = payload as Record<string, unknown>;
  if (typeof root.summary !== "string") return { payload, trimmed: false };
  const trimmed = trimSummary(root.summary);
  if (trimmed === root.summary) return { payload, trimmed: false };
  return { payload: { ...root, summary: trimmed }, trimmed: true };
}

export function trimSummary(summary: string | null | undefined, max: number = SUMMARY_MAX_CHARS): string {
  return trimToCeiling(summary, max);
}

/**
 * Fits text to a ceiling without cutting a word in half: the last sentence end when it keeps at least 60% of the
 * budget, otherwise the last space. Shared with the section-item repair in contract.ts, because two copies of this
 * rule would drift and the section items are read by a person, not only counted.
 */
export function trimToCeiling(text: string | null | undefined, max: number): string {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  // A sentence boundary that keeps at least 60% of the budget reads better than a word cut.
  if (lastStop >= Math.floor(max * 0.6)) return cut.slice(0, lastStop + 1).trim();
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\-]$/, '').trim();
}
