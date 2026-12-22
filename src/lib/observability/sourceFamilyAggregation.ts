/**
 * Family-level freshness, from board-level run records.
 *
 * ingest_runs.per_source_counts is keyed by whatever the writer had: the TypeScript path writes one key per board
 * (`bamboohr-kchc`, `ashby-jane`), the Python path writes a family name per source row (`arbeitnow`), and 59 keys in a
 * three-day window used a colon (`ashby:openai`) beside the dash spelling of the same board (`ashby-openai`). A list of
 * expected families compared literally against those keys matches almost nothing, and a list of 20,000 board ids is not
 * a contract anyone can hold: it does not fit an environment variable, and a run visits only a fraction of the boards.
 *
 * So the gate judges families, and this module is the one place that decides which key belongs to which family. It is
 * a heuristic and it is written down as one: a key's family is the LONGEST configured family name it either equals or
 * starts with followed by `-` or `:`. Longest-match is what keeps a family whose own name contains a dash
 * (`greenhouse-board`) from being swallowed by the shorter one, and it is why a separator change by a writer cannot
 * split one board into two half-fresh records.
 *
 * Where it breaks, stated: a board id whose own first segment happens to equal a different configured family is
 * mis-attributed, and a key that names no configured family cannot be mapped at all. Those keys are reported as unknown
 * and count as evidence for nothing; they are never guessed into a family. That is also why the configured list comes
 * from the keys a real run wrote, not from jobs.source, whose vocabulary only touched one of 14,870 keys.
 */
import type { IngestRunSnapshot } from "@/lib/observability/sourceHealth";

/** Metadata keys that ride inside per_source_counts and are not sources. Excluded by name, before any shape test:
 *  `coverage` is the run's own shard record, `ai_enrichment` is the AI pass's coverage, and `summary` is the run's own
 *  totals. A key named `ashby` is a source however it looks; these are not sources however they look.
 *
 *  `summary` was missing until 21 Dec, so every run reported it as an unknown source family and the drift warning
 *  fired on every read - which is the same as no warning, because nobody reads a warning that is always there. A
 *  reserved key belongs here by name, not by being restructured out of the storage: the row is the run's own record
 *  and the drift check is what should know the difference. */
export const NON_SOURCE_KEY_NAMES = new Set(["coverage", "ai_enrichment", "summary"]);

export interface FamilyAggregation {
  /** The rows, with per_source_counts rewritten to family totals. `coverage` is carried through: in-flight detection
   *  reads it, and dropping it would turn a run in flight into a blind row. */
  runs: IngestRunSnapshot[];
  /** Keys that matched no configured family, distinct and sorted. Vocabulary drift to report, never to judge. */
  unknownKeys: string[];
  /** How many distinct board keys each family contributed, for the record line. */
  boardKeysByFamily: Record<string, number>;
}

/** The family a key belongs to, or null when it belongs to none. Longest configured match wins; `-` and `:` are both
 *  separators. Case-insensitive: writers have not agreed on case either. */
export function familyOfKey(key: string, families: readonly string[]): string | null {
  const k = String(key).trim().toLowerCase();
  if (!k || NON_SOURCE_KEY_NAMES.has(k)) return null;
  let best: string | null = null;
  for (const raw of families) {
    const family = String(raw).trim().toLowerCase();
    if (!family) continue;
    const matches = k === family || k.startsWith(`${family}-`) || k.startsWith(`${family}:`);
    if (matches && (best === null || family.length > best.length)) best = family;
  }
  return best;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Rewrites each row's per_source_counts into family totals.
 *
 * A family's total is the sum of its board counts, and it stays absent from a row that had no key of that family: the
 * freshness evaluator reads an absent key as "this row could not see it", which is the truth, and a zero as a
 * successful zero, which is a different fact. When any contributing value is not a usable count the family is written
 * as null for that row, so the evaluator treats the row as ambiguous for it rather than summing over a hole.
 */
export function aggregateRunsByFamily(
  runs: readonly IngestRunSnapshot[],
  families: readonly string[]
): FamilyAggregation {
  const unknown = new Set<string>();
  const boardKeysByFamily: Record<string, number> = {};
  const seenBoardKeys = new Set<string>();
  const out: IngestRunSnapshot[] = [];

  for (const run of Array.isArray(runs) ? runs : []) {
    const raw = run?.per_source_counts;
    const entries = raw && typeof raw === "object" && !Array.isArray(raw) ? Object.entries(raw as Record<string, unknown>) : [];
    const totals = new Map<string, number | null>();
    for (const [key, value] of entries) {
      const family = familyOfKey(key, families);
      if (!family) {
        const k = String(key).trim().toLowerCase();
        if (k && !NON_SOURCE_KEY_NAMES.has(k)) unknown.add(k);
        continue;
      }
      const boardKey = `${family}|${String(key).trim().toLowerCase()}`;
      if (!seenBoardKeys.has(boardKey)) {
        seenBoardKeys.add(boardKey);
        boardKeysByFamily[family] = (boardKeysByFamily[family] ?? 0) + 1;
      }
      const current = totals.get(family) ?? 0;
      totals.set(family, current === null || !isCount(value) ? null : current + value);
    }
    const perSource: Record<string, unknown> = {};
    for (const [family, total] of totals) perSource[family] = total;
    // Carried through, never judged: the evaluator excludes it by name, and in-flight detection needs it.
    const coverage = (raw as Record<string, unknown> | undefined)?.coverage;
    if (coverage !== undefined) perSource.coverage = coverage;
    out.push({ ...run, per_source_counts: perSource });
  }

  return { runs: out, unknownKeys: Array.from(unknown).sort(), boardKeysByFamily };
}
