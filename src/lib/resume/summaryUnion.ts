/**
 * src/lib/resume/summaryUnion.ts
 *
 * The AI's resume summary ADDS to the parser's; it does not replace it (row 535, 28 Dec 2026).
 *
 * `extractResumeFactsWithGroq` merges the model's answer over the parser's profile with
 * `summary: parsed.summary || baseProfile.summary`, so a model summary stands in place of the parser's whole summary
 * rather than merging into it. Since the heading card landed, the parser's summary is where the reader's own words
 * live - the summary heading's sentences and the objective's - so a Pro reader lost them whenever the model answered
 * with a summary of its own, and `security.ts:367` asks the model for one, so that is the ordinary case rather than
 * the rare one.
 *
 * The shape is the one this repo already uses twice: `skillsSectionUnion.unionSectionSkills` puts the parser's skills
 * back on top after the model replaces the list, and the location goes through the parser's own row-34 rule before it
 * is used. This is the same rule for prose - the parser's sentences first and whole, the model's text after them only
 * where it says something they do not already say, each sentence once.
 *
 * Onboarding is a different door: `mergeAiProfile` never reads `ai.summary`, so nothing here changes it.
 */
import { AI_FIELD_LENGTH_CAPS } from "@/lib/ai/security";

/**
 * A sentence edge is a full stop, question mark or exclamation followed by whitespace and something that starts a new
 * sentence. A stop followed by a lower-case word is NOT an edge, so "Backend engineer at Acme Inc. with four years" is
 * one sentence and an abbreviation does not split it. A line break is always an edge: resumes put one sentence per
 * line far more often than they put two on one.
 */
const SENTENCE_EDGE = /(?<=[.!?])[ \t]+(?=["'(\[]?[A-Z0-9])/;

/** The sentences of a block of prose, trimmed, with runs of whitespace collapsed. */
export function splitSummarySentences(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n+/)
    .flatMap((line) => line.split(SENTENCE_EDGE))
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length > 0);
}

/** Case-, punctuation- and spacing-insensitive key: "Acme, Inc." and "acme inc" are the same sentence. */
const sentenceKey = (sentence: string) => sentence.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The parser's summary followed by whatever the model adds. Every parser sentence stays, whole and in its own order;
 * a model sentence that repeats one the parser already said - or that the parser's text already contains - is dropped;
 * the result is capped at the field's own limit.
 */
export function mergeResumeSummary(
  parsedSummary: string | null | undefined,
  aiSummary: string | null | undefined,
  cap: number = AI_FIELD_LENGTH_CAPS.summary
): string {
  const parsedSentences = splitSummarySentences(parsedSummary);
  const kept = [...parsedSentences];
  const seen = new Set(parsedSentences.map(sentenceKey));
  const parsedText = parsedSentences.map(sentenceKey).join(" ");

  for (const sentence of splitSummarySentences(aiSummary)) {
    const k = sentenceKey(sentence);
    if (!k || seen.has(k)) continue;
    // "Adds something the parser's summary does not already say": a model sentence the parser's own text already
    // carries, word for word, is a repeat however it is punctuated.
    if (parsedText.includes(k)) continue;
    seen.add(k);
    kept.push(sentence);
  }

  const merged = kept.join(" ").trim();
  return merged.length > cap ? merged.slice(0, cap).trimEnd() : merged;
}

/**
 * The model's headline must not be a sentence of the summary (row 535's headline half, 28 Dec 2026).
 *
 * A summary that opens "Backend engineer at Acme Inc. with four years building payment systems" and a headline of the
 * same words puts the same sentence on the card twice, once under a heading that says it is a title. The test is on
 * WHOLE SENTENCES of the summary, not on a full match: a headline carrying one sentence of a three-sentence summary is
 * a repeat, and so is one carrying two. When the model's headline repeats, the parser's own headline is used; the
 * repeat test never leaves the card with no headline at all unless the parser's headline is itself a repeat (or there
 * is none), which is the one case where there is nothing honest left to print.
 *
 * Sentence edges are the same rule as the summary merge: a full stop followed by a lower-case word is not an edge, so
 * "Backend engineer at Acme Inc. with four years" is one sentence and an abbreviation cannot make a role a repeat.
 */
const normaliseHeadline = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

export function headlineRepeatsSummary(headline: string | null | undefined, summary: string | null | undefined): boolean {
  const headlineKey = normaliseHeadline(headline ?? "");
  if (!headlineKey) return false;
  return splitSummarySentences(summary).some((sentence) => {
    const key = normaliseHeadline(sentence);
    return key.length > 0 && headlineKey.includes(key);
  });
}

export function resolveResumeHeadline(
  parsedHeadline: string | null | undefined,
  aiHeadline: string | null | undefined,
  summary: string | null | undefined
): string {
  const parsed = (parsedHeadline ?? "").trim();
  const ai = (aiHeadline ?? "").trim();
  if (!ai) return parsed;
  if (!headlineRepeatsSummary(ai, summary)) return ai;
  // The model's headline is a sentence of the summary: the parser's headline stands, unless it repeats too.
  return parsed && !headlineRepeatsSummary(parsed, summary) ? parsed : "";
}
