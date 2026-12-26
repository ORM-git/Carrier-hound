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
 * stronger sentence needs a stored per-row fetch result, which the schema does not have yet (row 335 and after).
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
}

/**
 * Under this, stored text is a snippet rather than a body. One number, stated once. It matches the fetch-side floor
 * (`DESCRIPTION_STUB_FLOOR` in scripts/adapters/descriptionFetch.ts): above every list snippet measured and below the
 * shortest genuine posting. Length decides a label here; it never decides whether a row has a description at all.
 */
export const DESCRIPTION_SNIPPET_FLOOR = 400;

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
  if (stored.state === "none" || stored.text.trim().length === 0) return { state: "empty", text: "", source: null };

  const text = stored.text;
  return { state: text.trim().length < floor ? "snippet" : "complete", text, source: "stored" };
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

/**
 * The size of a stored body, without the body (26 Dec 2026).
 *
 * A reader who is neither signed in nor Pro is served `descriptionState` and never the text: both feed shapes empty
 * `description` for that reader (`recommended/route.ts` masked shape, `search/route.ts`), and a guest has no score to
 * make from the body either. The full read still ran for them, one page of posting bodies per answer, and every one of
 * those bodies was then discarded. Measured live on build 064a05734, guest, banded `yearsBands=0-1`, pageSize 50: 50 of
 * 50 rows came back `complete` with `description` length 0, and the read cost 452ms for 10 ids against 897-913ms for
 * 50 - the one recommended-only cost on the page that grows with page size.
 *
 * So the state comes from the length alone. `char_length` is computed in the database by the
 * `job_description_states` view (migration 20261226a), and `resolveDescriptionState` applies the same precedence and
 * the same floor `resolveDescriptionRead` does, so a row reports the state it reported before the text was fetched.
 */
export interface StoredDescriptionPresence {
  state: StoredDescriptionState;
  chars: number;
}

export function unavailablePresence(): StoredDescriptionPresence {
  return { state: "unavailable", chars: 0 };
}

export function noneStoredPresence(): StoredDescriptionPresence {
  return { state: "none", chars: 0 };
}

/** Every id asked for, marked unavailable: the fallback a budgeted presence read returns. */
export function unavailablePresenceMap(ids: string[]): Map<string, StoredDescriptionPresence> {
  const map = new Map<string, StoredDescriptionPresence>();
  for (const id of Array.from(new Set(ids.filter(Boolean)))) map.set(id, unavailablePresence());
  return map;
}

/**
 * One read of `job_description_states` for the ids in hand: the same shape and the same failure contract as
 * `readStoredDescriptions`, with the size where the text used to be. An id with no row is `none`; a query error marks
 * all of them `unavailable`, so a failed read cannot pass for an empty posting.
 */
export async function readStoredDescriptionPresence(
  supabaseAdmin: any,
  ids: string[]
): Promise<Map<string, StoredDescriptionPresence>> {
  const map = new Map<string, StoredDescriptionPresence>();
  const validIds = Array.from(new Set(ids.filter(Boolean)));
  if (validIds.length === 0) return map;

  for (const id of validIds) map.set(id, noneStoredPresence());

  try {
    const { data, error } = await (supabaseAdmin as any)
      .from("job_description_states")
      .select("job_id, text_chars")
      .in("job_id", validIds);

    if (error) return unavailablePresenceMap(validIds);

    if (Array.isArray(data)) {
      for (const row of data) {
        if (!row?.job_id) continue;
        const chars = Number(row.text_chars);
        map.set(String(row.job_id), { state: "stored", chars: Number.isFinite(chars) && chars > 0 ? chars : 0 });
      }
    }
    return map;
  } catch {
    return unavailablePresenceMap(validIds);
  }
}

/**
 * The row's state from its size alone, with `resolveDescriptionRead`'s precedence: the row's own column first (and its
 * own length decides the label), then the stored body's length. A row that was never asked for, or a read that failed,
 * is `unavailable` - never `empty`.
 */
export function resolveDescriptionState(
  jobDescription: unknown,
  presence: StoredDescriptionPresence | undefined,
  floor: number = DESCRIPTION_SNIPPET_FLOOR
): DescriptionReadState {
  const column = typeof jobDescription === "string" ? jobDescription.trim() : "";
  if (column.length > 0) return column.length < floor ? "snippet" : "complete";

  if (!presence) return "unavailable";
  if (presence.state === "unavailable") return "unavailable";
  if (presence.state === "none" || presence.chars <= 0) return "empty";
  return presence.chars < floor ? "snippet" : "complete";
}
