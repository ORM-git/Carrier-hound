/**
 * The posting body, read once, with the failure visible. Row 334.
 *
 * The body lives in two places: `jobs.description` (empty on almost every row - measured 14 Dec on the 600 newest
 * active rows, 60 of 60 sampled had nothing there) and `job_descriptions.description_text` (where the real text is).
 * Every reader of a posting had its own copy of "read the second one, prefer the first", and every copy answered an
 * empty map when the read failed. A failed read and a posting that genuinely has no text came back identical, and the
 * job page printed the stronger of the two claims - that the posting came with no description - on evidence that was
 * only ever about us.
 *
 * This module keeps the precedence that was already in place (`resolveDescription` in ./jobDescriptions, moved here)
 * and adds the part that was missing: the state of the read.
 *
 * The four states, and nothing else:
 *   complete    - stored text found, at or above the floor
 *   snippet     - stored text found, under the floor
 *   empty       - the read succeeded and both places are empty
 *   unavailable - the read itself failed: a query error, or the time budget ran out
 *
 * `empty` says nothing about the source. It means "nothing in what we store", never "the posting has none": the
 * stronger sentence needs a stored per-row fetch result. `jobs.description_fetch_result` is that column (row 335, migration
 * 20270101m): written by the ingest lanes once it is applied, and not read here yet.
 */

/**
 * WHAT THIS READS, AND WHAT IT ASSUMES
 *
 * Two columns on `job_descriptions`: `job_id`, which the read filters on, and `description_text`, which is the only
 * text column it selects. `jobs.description` is not read here - callers hand it in as the row's own column - and it
 * keeps the precedence it had before: the row's column first, then the stored text.
 *
 * The shape assumptions, written down because the table in production is not the table the migrations describe:
 *
 *   1. One row per job, keyed by job_id. Two rows for one job would silently keep the last one. The migration makes
 *      job_id the primary key, which is why this has never had to be handled.
 *   2. One text field holds the body. If the body ever lives in `sections` (jsonb) rather than in a text column, this
 *      reader sees nothing and answers `empty` for every row - a truthful-looking answer to the wrong question.
 *      Preferring `sections` when present is real work with its own testing, and it belongs with row 335 (the stored
 *      per-row fetch state), not here.
 *
 * That the divergence exists is already known in this repo: `scripts/ingest.ts` probes `job_descriptions.sections` at
 * runtime and keeps a capability flag for it, noted as owner SQL (20261206d) with no migration creating it, and the
 * 23 Dec lock-down migration records a production table (`job_descriptions_free_text_backup_20261223`) that has no
 * migration at all. A reader that assumes the migrations are the schema would be wrong twice over.
 */

export type DescriptionReadState = "complete" | "snippet" | "empty" | "unavailable";

/** Where the text came from: the row's own column, or `job_descriptions`. */
export type DescriptionReadSource = "column" | "stored" | null;

export interface DescriptionRead {
  state: DescriptionReadState;
  text: string;
  source: DescriptionReadSource;
}

/** The state of the stored-text read alone, before the row's own column is considered. */
export type StoredDescriptionState = "stored" | "none" | "unavailable";

export interface StoredDescriptionRead {
  state: StoredDescriptionState;
  text: string;
  /**
   * Characters of `description_text`, when the answer came from `description_chars` and the text was never read
   * (27 Dec 2026). Set only by `readDeferredDescriptions`; every other producer leaves it undefined and behaves
   * exactly as before.
   */
  chars?: number;
}

/**
 * Under this, stored text is a snippet rather than a body. One number, stated once. It matches the fetch-side floor
 * (`DESCRIPTION_STUB_FLOOR` in scripts/adapters/descriptionFetch.ts): above every list snippet measured and below the
 * shortest genuine posting. Length decides a label here; it never decides whether a row has a description at all.
 *
 * THE UNIT IS UTF-16 CODE UNITS - what `String.length` returns - and never PostgreSQL `length()`, which counts code
 * points and differs by one per astral character (an emoji is two units and one code point). Every reader here is
 * JavaScript, and `job_descriptions.description_chars` is stamped in that same unit
 * (`20261227s`, live since 10:39Z on 27 Dec, whose column comment says so). A body of 250 emoji is 500 units and reads
 * `complete` here; the same body measured in code points is 250 and would read `snippet`. Both sides of this comparison
 * must stay in one unit or the boundary moves by one per emoji, which is exactly the kind of silent label change nobody
 * would ever see in a diff.
 */
export const DESCRIPTION_SNIPPET_FLOOR = 400;

/**
 * The stored-length field, written with the text at every site that upserts a body (27 Dec 2026).
 *
 * One definition so the unit is decided once: `description_chars` is characters of `description_text`, and the read that
 * defers a body to the click uses it to keep telling a snippet from a complete posting without paying for the text.
 * A NULL value is "not measured yet" and falls back to reading the text; this helper never writes NULL.
 */
export function descriptionCharsField(text: string): { description_chars: number } {
  // `String.length`: UTF-16 code units, the unit DESCRIPTION_SNIPPET_FLOOR is compared in. Not `Array.from(text).length`
  // and not a database-side `length()` - either would put the stamp and the comparison in different units.
  return { description_chars: text.length };
}

export function unavailableStoredRead(): StoredDescriptionRead {
  return { state: "unavailable", text: "" };
}

export function noneStoredRead(): StoredDescriptionRead {
  return { state: "none", text: "" };
}

/** The default a budgeted read falls back to: every id it asked for, marked unavailable rather than silently empty. */
export function unavailableStoredMap(ids: string[]): Map<string, StoredDescriptionRead> {
  const map = new Map<string, StoredDescriptionRead>();
  for (const id of Array.from(new Set(ids.filter(Boolean)))) map.set(id, unavailableStoredRead());
  return map;
}

/**
 * One read of `job_descriptions` for the ids in hand. Every id asked for comes back with an entry: a query error marks
 * all of them unavailable, and an id with no row is `none`, which is a fact about the read rather than a failure.
 */
export async function readStoredDescriptions(
  supabaseAdmin: any,
  ids: string[]
): Promise<Map<string, StoredDescriptionRead>> {
  const map = new Map<string, StoredDescriptionRead>();
  const validIds = Array.from(new Set(ids.filter(Boolean)));
  if (validIds.length === 0) return map;

  for (const id of validIds) map.set(id, noneStoredRead());

  try {
    const { data, error } = await (supabaseAdmin as any)
      .from("job_descriptions")
      .select("job_id, description_text")
      .in("job_id", validIds);

    // The error was dropped here before: `const { data } = await ...` inside an empty catch meant a failing query
    // answered with an empty map, which every caller read as "no description".
    if (error) return unavailableStoredMap(validIds);

    if (Array.isArray(data)) {
      for (const row of data) {
        if (row?.job_id && typeof row.description_text === "string") {
          map.set(String(row.job_id), { state: "stored", text: row.description_text });
        }
      }
    }
    return map;
  } catch {
    return unavailableStoredMap(validIds);
  }
}

/** The stored-text read as a caller already holding the text (an embedded join) can state it. */
export function storedReadFromText(text: unknown): StoredDescriptionRead {
  return typeof text === "string" && text.length > 0 ? { state: "stored", text } : noneStoredRead();
}

/**
 * The same read, for a page that only needs the LABEL and not the body (27 Dec 2026).
 *
 * The feed reads the bodies of every row it serves in order to say one thing per card: whether the posting has a body
 * or only a snippet. That read is the bytes that scale with the page - 50 rows meant 50 bodies - and it is the read
 * that turns into a 503 on a slow hop. `description_chars` answers the same question with one integer per row.
 *
 * What comes back, per id, is exactly what `readStoredDescriptions` would have said about the state, with the text
 * left empty:
 *   - a row with a measured length: state `stored` with `chars`, no text. The label is derived from the length by
 *     `resolveDescriptionRead`, on the same floor the text path uses.
 *   - a row whose length was never measured (NULL - the column is being backfilled): the text is read, for those ids
 *     only. That is the old cost for those rows, which is why the counts are returned: a page that fell back on
 *     every row must not be readable as a fast page.
 *   - no row: `none`, a fact about the read rather than a failure.
 *   - the length read failed: the text is read instead, so a broken cheap read cannot turn every card's label into
 *     `unavailable` while the body was one query away.
 *
 * `fromColumn` and `fromText` are the two counts, reported on the page's timing line so a working fast path on a
 * partly-filled column is distinguishable from one that silently fell back everywhere.
 */
export interface DeferredDescriptionReadResult {
  map: Map<string, StoredDescriptionRead>;
  /** Ids whose label came from `description_chars`: no body was read for them. */
  fromColumn: number;
  /** Ids that needed the body because their length was never measured (or the length read failed). */
  fromText: number;
}

export async function readDeferredDescriptions(
  supabaseAdmin: any,
  ids: string[]
): Promise<DeferredDescriptionReadResult> {
  const map = new Map<string, StoredDescriptionRead>();
  const validIds = Array.from(new Set(ids.filter(Boolean)));
  if (validIds.length === 0) return { map, fromColumn: 0, fromText: 0 };

  const unmeasured: string[] = [];
  // Counted where it is decided, not derived from the id count: an id with no row at all was answered by the read
  // (nothing is stored for it), not by the column, and counting it as a column answer is exactly the number that
  // would make a page look faster than it was.
  let measured = 0;
  let readFailed = false;

  try {
    const { data, error } = await (supabaseAdmin as any)
      .from("job_descriptions")
      .select("job_id, description_chars")
      .in("job_id", validIds);

    if (error) {
      readFailed = true;
    } else if (Array.isArray(data)) {
      const seen = new Set<string>();
      for (const row of data) {
        const id = row?.job_id ? String(row.job_id) : "";
        if (!id) continue;
        seen.add(id);
        const chars = typeof row.description_chars === "number" ? row.description_chars : null;
        if (chars === null) unmeasured.push(id);
        else {
          measured += 1;
          map.set(id, { state: "stored", text: "", chars });
        }
      }
      // An id with no row in `job_descriptions` has no stored body: the read succeeded and found nothing.
      for (const id of validIds) if (!seen.has(id)) map.set(id, noneStoredRead());
    } else {
      readFailed = true;
    }
  } catch {
    readFailed = true;
  }

  if (readFailed) {
    // The cheap read is an optimisation, never the answer: fall back to the read that was here before.
    const fallback = await readStoredDescriptions(supabaseAdmin, validIds);
    return { map: fallback, fromColumn: 0, fromText: validIds.length };
  }

  if (unmeasured.length === 0) {
    return { map, fromColumn: measured, fromText: 0 };
  }

  const textRead = await readStoredDescriptions(supabaseAdmin, unmeasured);
  for (const [id, read] of textRead) map.set(id, read);
  return { map, fromColumn: measured, fromText: unmeasured.length };
}

/**
 * The posting body, with the precedence that was already in place: the row's own column first, then the stored text.
 * `stored` is undefined when the id was never asked for, which is a bug at the call site rather than a state - it is
 * treated as unavailable so a missed id cannot masquerade as an empty posting.
 */
export function resolveDescriptionRead(
  jobDescription: unknown,
  stored: StoredDescriptionRead | undefined,
  floor: number = DESCRIPTION_SNIPPET_FLOOR
): DescriptionRead {
  const column = typeof jobDescription === "string" ? jobDescription.trim() : "";
  if (column.length > 0) {
    return { state: column.length < floor ? "snippet" : "complete", text: jobDescription as string, source: "column" };
  }

  if (!stored) return { state: "unavailable", text: "", source: null };
  if (stored.state === "unavailable") return { state: "unavailable", text: "", source: null };
  if (stored.state === "none") return { state: "empty", text: "", source: null };

  // A deferred answer: the length is known and the body was never read, so the label comes from the length. Same
  // boundaries as the text branch below - the floor decides a label, and a measured zero is `empty` (the read
  // succeeded and there is nothing stored), not a failure. The text stays empty on purpose: the page defers the body
  // to the click, and a reader that wants it asks for it there.
  if (typeof stored.chars === "number" && stored.text.trim().length === 0) {
    if (stored.chars === 0) return { state: "empty", text: "", source: null };
    return { state: stored.chars < floor ? "snippet" : "complete", text: "", source: "stored" };
  }

  if (stored.text.trim().length === 0) return { state: "empty", text: "", source: null };

  const text = stored.text;
  // RAW length, not trimmed (27 Dec 2026): this is the same quantity `description_chars` is stamped from, and the label
  // is reader-visible, so the same body must not read `snippet` on one route and `complete` on another. The trim was
  // here first and it moved the boundary by whatever whitespace a body happened to end with - invisible until a posting
  // ends in a line of spaces and the card disagrees with the click. A body with no content at all is still `empty`,
  // decided above on the trimmed text; trailing whitespace is a display concern, not a completeness one.
  return { state: text.length < floor ? "snippet" : "complete", text, source: "stored" };
}

/**
 * The row the score is computed from: the same row with its posting body resolved (score issue, 25 Dec 2026).
 *
 * One rule for every place that prints a number for a row - the feed card, a Free reader's detail
 * (/api/jobs/search?id=), a Pro reader's detail (/api/jobs/pro?id=) and the deadline fallback page - so a row cannot be
 * scored on its body on one surface and on its empty column on another. Live on a873cb44f the detail of one posting
 * read 42 under an 82 card, its parts adding up to 42 on inputs that had no text in them.
 *
 * Returns the row itself when the text does not change, and a copy otherwise: the caller's row keeps what it read, so a
 * description state computed from it still says where the text came from.
 */
export function scoreInputRow<T extends { description?: unknown }>(row: T, stored: StoredDescriptionRead | undefined): T {
  const text = resolveDescriptionRead(row.description, stored).text;
  return text === row.description ? row : { ...row, description: text };
}

/**
 * The same rule, applied to a row the caller owns and will serve: the body goes on the row and the state beside it. The
 * feed page and the search reads hydrate their rows this way and then score them, so the number they print is
 * `scoreInputRow` of what they read.
 */
export function hydrateScoreInputRow(row: { description?: unknown; descriptionState?: unknown }, stored: StoredDescriptionRead | undefined): DescriptionRead {
  const read = resolveDescriptionRead(row.description, stored);
  row.description = read.text;
  row.descriptionState = read.state;
  return read;
}

/** The body as a string, for callers that only need the text. */
export function textOf(read: DescriptionRead | undefined): string {
  return read?.text ?? "";
}

/** The state as it travels on a row, for the page that has to word the absence. */
export function descriptionStateOf(row: unknown): DescriptionReadState | undefined {
  const state = (row as { descriptionState?: unknown } | null | undefined)?.descriptionState;
  return state === "complete" || state === "snippet" || state === "empty" || state === "unavailable"
    ? state
    : undefined;
}
