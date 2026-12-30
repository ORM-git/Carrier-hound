/**
 * A job title that is really a board's requisition number.
 *
 * "2026-4471", "88421" and "REQ-8842" are identifiers a board used where a title goes. They cannot be searched,
 * they cannot be scored against a resume, and they render to a reader as a line of digits. This rule names them so
 * the ingest write path can drop them, and nothing else in the pipeline has to know the shape.
 *
 * The rule is deliberately arithmetic rather than a pattern list, because a pattern list over every board's feed
 * either misses a board's house style or starts eating real titles:
 *
 *   1. Strip separators - whitespace, `-`, `_`, `/`, `.`, `#`, `:` - because "REQ-8842" and "REQ 8842" are the
 *      same identifier, and the separators say nothing about whether a title is real.
 *   2. Nothing left, or no letters left at all -> identifier. "2026-4471" leaves 8 characters and 0 letters.
 *   3. Letters fewer than half of what remains -> identifier. "REQ-8842" leaves 7 characters and 3 letters,
 *      "J 1396" leaves 5 and 1, "88421" leaves 5 and 0.
 *
 * What the half rule keeps, and this is the whole point of it: "SDE 2" leaves 4 characters and 3 letters,
 * "Level 3" leaves 6 and 5, "3D Artist" leaves 8 and 6, "SAP S/4HANA Consultant" leaves 18 and 15. A title a reader
 * would recognise survives; a requisition number does not.
 *
 * Empty and whitespace-only titles are not this rule's business: the emptiness check beside it already rejects them,
 * and answering "identifier" for them would put them in this rule's reject count and make that count wrong.
 */
export function isIdentifierTitle(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') return false;
  const stripped = raw.replace(/[\s\-_/.#:]/g, '');
  if (stripped.length === 0) return false;
  const letters = stripped.replace(/[^\p{L}]/gu, '').length;
  if (letters === 0) return true;
  return letters * 2 < stripped.length;
}

/** One rejected row, kept so a run can be read back afterwards. */
export interface IdentifierTitleReject {
  title: string;
  source: string;
}

const rejects: IdentifierTitleReject[] = [];

/**
 * Record a rejected title. The run log is the only place this goes today: there is no reject plumbing on the write
 * path, and a new ingest_runs column is a migration, which is not this change's to apply.
 */
export function noteIdentifierTitleReject(title: string, source: string): void {
  rejects.push({ title, source });
  // One line per reject, structured, so the day-one read-back is a grep over the run log rather than a table.
  console.warn(`[IdentifierTitle] dropped title=${JSON.stringify(title)} source=${JSON.stringify(source)}`);
}

/** Take everything recorded so far, clearing the buffer. Used at the end of a board and by tests. */
export function drainIdentifierTitleRejects(): IdentifierTitleReject[] {
  return rejects.splice(0, rejects.length);
}
