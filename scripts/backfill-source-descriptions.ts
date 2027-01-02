/**
 * scripts/backfill-source-descriptions.ts
 *
 * Fills posting bodies for sources whose adapters can do better than the list payload:
 *
 *   workable, breezy        one request per BOARD (the adapter asks for details/verbose), 0 per posting
 *   bamboohr, oracle,       one request per POSTING (the body only exists on a detail endpoint)
 *   paylocity, careerplug,
 *   rippling, successfactors
 *
 * Why a separate run instead of the hourly shard: the shard fetches ~1,620 sources inside a per-source
 * timeout and is paced at one request per second per registrable domain, so 106k detail requests inside
 * it would starve list fetches and write nothing. This runs as a background job, one request at a time
 * per domain, and stops dead on the first 429 or block instead of retrying through it.
 *
 * It writes only rows whose stored text is missing, or is a snippet under the 400-character floor that the posting's own
 * page can better with longer text (row 276). It is safe to re-run and safe to interrupt: every batch is committed before
 * the next one starts.
 *
 * Usage:
 *   npx tsx scripts/backfill-source-descriptions.ts --source=workable,breezy --dry
 *   npx tsx scripts/backfill-source-descriptions.ts --source=bamboohr --per-board=400 --limit=5000
 *   npx tsx scripts/backfill-source-descriptions.ts --source=all
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.
 */
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { getAdapter } from './adapters';
import { SourceConfig } from './types';
import type { FetchContext } from './adapters/types';
import { countDescriptionResults, DESCRIPTION_FETCH_RESULT_COLUMN, writeDescriptionFetchResults } from './utils/descriptionFetchResult';
import { rowSkillsForIngest } from '../src/lib/ingest/rowSkills';
import { scoringInputsForLateBody } from '../src/lib/jobs/scoringInputs';
import { BACKFILL_SOURCE_ORDER } from '../src/lib/ingest/backfillSourceOrder';
import { blocksTheRun } from './utils/robotsRequest';
import { clampPostingDate } from './utils/postingDate';
import { cleanAndTruncateDescription, DESCRIPTION_STORE_CHARS } from './utils/sanitizer';
import { isStubDescription } from './adapters/descriptionFetch';
import { descriptionCharsField } from '../src/lib/jobs/descriptionRead';

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry');
const valueOf = (name: string): string | null => {
  const withEq = args.find((a) => a.startsWith(`--${name}=`));
  if (withEq) return withEq.slice(name.length + 3);
  const idx = args.indexOf(`--${name}`);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : null;
};

/**
 * Exit codes, named where the next reader looks first.
 *
 * The run has to be loud about the one state that is a defect and quiet about the two that are normal, so
 * each code answers a different question. Before this, one code carried all of them: a source whose postings
 * had aged out of its listing and a source whose fetched bodies failed to write both exited 4, so a real
 * write defect looked exactly like a backlog reaching its natural end and the seven sources that did work
 * were invisible behind it.
 *
 *   0  OK. Wrote something; or nothing on the board to write it from, which is what a backlog older than
 *      the listings looks like when it finishes; or a dry run. Breezy on 22 Dec is this case: 2,493 postings
 *      fetched, 0 carried a body, 1,129 rows needed one. Nothing failed, the postings are gone.
 *   1  The run itself failed - credentials, an unhandled error. No decision was reached about any row.
 *   2  A source name the script does not know. Nothing ran.
 *   3  A domain refused (robots.txt, 403, 429). Retryable, and it is checked before 4 on purpose: a block is a
 *      property of the host, and a source behind it can only report zero because it never got the chance.
 *      Rippling's 403 is this case, and it used to exit 4.
 *   4  Bodies were in hand this fire and none landed. The one that must stay loud: the source answered with
 *      text and the write did not take it. Workable on 22 Dec is this case - 13 bodies, 0 written, one body the
 *      request could not carry failing the whole batch.
 *   5  Nothing was reached. Candidates existed, no posting came back, and no domain refused: the fire ran out
 *      of boards before it ran out of rows, or every fetch failed. Coverage, not a defect - at 54 of 1,090
 *      boards a fire this is the normal state of a breezy fire and it must not read as a failure.
 *   6  Out of time. Everything written is committed and the next fire resumes from here; the message names how
 *      many boards were never visited.
 */
export const EXIT = {
  ok: 0,
  fatal: 1,
  unknownSource: 2,
  blocked: 3,
  writeFailed: 4,
  nothingReached: 5,
  outOfTime: 6,
} as const;

const LIST_MODE = new Set(['workable', 'breezy']);
/**
 * Sources whose posting date only exists on the detail endpoint, so the same pass that reads the body can also
 * fill it. Rippling's v2 list has no date field at all, which leaves every row sorting to the tail of a
 * `posted_at DESC NULLS LAST` feed. Fill-only: a row that already has a date is never touched.
 */
const POSTED_AT_FILL = new Set(['rippling', 'bamboohr', 'careerplug', 'workable', 'breezy']);
const DETAIL_MODE = new Set(['bamboohr', 'oracle', 'paylocity', 'careerplug', 'rippling', 'successfactors', 'smartrecruiters', 'softgarden']);
/**
 * Adapters that reuse any stored text as it is, however short, so a snippet handed to them as known is never fetched.
 * Their snippets are left out of the known map instead, which makes them look unseen.
 */
const REUSES_SHORT_TEXT = new Set(['smartrecruiters']);
const ALL_SOURCES = BACKFILL_SOURCE_ORDER;

const requested = (valueOf('source') || 'all')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const sourcesToRun = requested.includes('all') ? ALL_SOURCES : requested;
for (const s of sourcesToRun) {
  if (!ALL_SOURCES.includes(s)) {
    console.error(`Unknown source "${s}". Known: ${ALL_SOURCES.join(', ')}`);
    process.exit(EXIT.unknownSource);
  }
}


/** Detail requests per board per run. The hourly path caps at 50; a backfill run can afford more. */
const PER_BOARD = Number(valueOf('per-board') || (DETAIL_MODE.has(sourcesToRun[0]) ? 400 : 50));
/** Rows written per source per run, 0 = no cap. */
const LIMIT = Number(valueOf('limit') || 0);
/** Boards visited per source per run, 0 = no cap. */
const MAX_BOARDS = Number(valueOf('boards') || 0);
/** Per-source fetch budget handed to the adapter; details are paced by the domain floor regardless. */
const BOARD_BUDGET_MS = Number(valueOf('budget-ms') || 20 * 60_000);
const WRITE_BATCH = 100;

function client(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error('Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
    process.exit(EXIT.fatal);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

/**
 * A 429 or a block stops the whole run. The adapters catch their own fetch failures so one bad posting
 * never fails a board, which would hide a block; this wrapper records it and the loop below aborts.
 */
let blocked: string | null = null;
const realFetch = globalThis.fetch;
/**
 * A robots.txt answer is not a refusal of the content.
 *
 * This wrapper stops the whole run on the first 429/403/503 so a block is loud instead of being retried through.
 * But the polite layer fetches robots.txt itself, and it already decides what a non-OK robots answer means: a 4xx
 * (403 included) is "unavailable", which under RFC 9309 section 2.3.1 means no restriction, so the fetch goes
 * ahead. Counting that same 403 as a block made the two disagree, and on 20 Dec the oracle job - the largest
 * description backlog in the corpus, 35,874 active rows - exited 3 having fetched nothing, because
 * oraclecloud.com answers 403 to robots.txt behind its WAF while serving its job API normally.
 */
globalThis.fetch = async (input: any, init?: any) => {
  const res = await realFetch(input, init);
  if (blocksTheRun(res.status, input)) {
    blocked = `HTTP ${res.status} from ${String(typeof input === 'string' ? input : input?.url).slice(0, 120)}`;
  }
  return res;
};

function loadSources(type: string): SourceConfig[] {
  const file = path.resolve(__dirname, 'config/companies-scheduled.json');
  const all = JSON.parse(fs.readFileSync(file, 'utf-8')) as SourceConfig[];
  return all.filter((s) => (s.type as string) === type && s.enabled !== false);
}

function buildSourceId(type: string, target: string): string {
  return `${type.trim().toLowerCase()}:${target.trim().toLowerCase()}`;
}

interface StoredRow {
  id: string;
  source_job_id: string | null;
  /** The employer, so the employer-mention gate can fire when the late body is read for skills (26 Dec 2026). */
  company: string | null;
  /** The longer of the two places a body can live: what decides whether this row needs work. */
  description: string | null;
  /** Whether a job_descriptions row exists at all (its text may still be empty). */
  hasDescriptionRow: boolean;
  /** job_descriptions.description_text exactly as read, null included: a guarded write compares against this. */
  tableText?: string | null;
  /** jobs.description exactly as read. Readers show it before the table's text, so a snippet here hides a filled body. */
  columnText?: string | null;
  title: string;
  /** The row's current posting date, so a fill can be counted and guarded before it is written. */
  posted_at: string | null;
  /** The latest date a fill may write: a job was posted before we first saw it (row 281). */
  first_seen_at?: string | null;
  /** The derived value already stored, if any. A row that has one is never re-derived by a body fill. */
  scoring_inputs?: unknown;
  /** The row's category, read by the derivation. */
  category?: string | null;
}

/** No text at all, as opposed to a snippet. These rows come first: a reader sees nothing on them. */
export function hasNoBodyAtAll(text: string | null | undefined): boolean {
  return !text || text.trim().length === 0;
}

/** Text, but under the floor: a list snippet, or a very short posting. Only the source can say which. */
export function isSnippet(text: string | null | undefined): boolean {
  return !hasNoBodyAtAll(text) && isStubDescription(text);
}

/**
 * Whether the text a board returned may be written over what the row holds (row 276, decided 1 Jan 2027).
 *
 * Nothing stored: any text may. A snippet under the floor: only longer text. Anything at or above the floor is never
 * replaced, whatever came back: overwriting a good body with a worse one is the one failure nobody would see. Both sides
 * are compared trimmed, and the incoming side as it would be stored, so a cut body cannot win on characters it loses.
 */
export function mayWriteBody(stored: string | null | undefined, incoming: string | null | undefined): boolean {
  if (hasNoBodyAtAll(incoming)) return false;
  if (hasNoBodyAtAll(stored)) return true;
  return isSnippet(stored) && storedBody(incoming as string).trim().length > (stored as string).trim().length;
}

/**
 * Which board a fire starts at.
 *
 * Every fire used to start at the first board in the file and stop when its time ran out, so a source whose boards do not
 * fit in one fire never reached the rest of them: 23 of 138 oracle boards a fire, the same 23. The start moves by the
 * golden ratio of the list, which spreads any run of consecutive fires evenly over it and keeps doing so when the
 * scheduler drops some of them, which it does (see the workflow's cron comment).
 */
export const FIRE_SLOT_MS = 3 * 60 * 60_000;
export function firstBoardFor(nowMs: number, boardCount: number): number {
  if (boardCount <= 1) return 0;
  const slot = Math.floor(nowMs / FIRE_SLOT_MS);
  return Math.floor(((slot * 0.6180339887498949) % 1) * boardCount);
}

/**
 * THE GATE RULE, in one place, because three rules broke it the same way in one day (22 Dec 2026).
 *
 * A backfill gate fails only when work was AVAILABLE and the write did not happen. Needing nothing to fetch is a
 * clean pass with the counts printed - never an exit 4. A false failure trains everyone to ignore the alert; a
 * fetched body that is discarded must keep failing loudly. Both halves are the rule.
 *
 * The three instances, and the shape of the fix each needed:
 *   - body:  workable fetched 13 bodies and wrote none -> failed (the right verdict). breezy needed 1,099 bodies,
 *            fetched 2,493 postings and had none to give, because its body-less rows are postings no longer on the
 *            boards -> passed, printed as "Nothing to fetch ... Not a failure".
 *   - date:  workable needed 1,696 posting dates and the boards offered none -> passed, same line. It had been
 *            failing the fire on the same false reading.
 *   - next:  any new rule here needs BOTH counts - how many rows needed the thing, and how many the board actually
 *            offered - and must route the zero-available case through `nothingToFetch`, not `emptyRuns`.
 *
 * What a finished run means, decided in one place so it can be tested without a database.
 *
 * A dry run, or a run with nothing to attempt, is a skip. An apply run that wrote something is ok. An apply run
 * that had rows needing a body and completed none is a failure, not a quiet success: a drain that writes nothing
 * looks exactly like one that finished the corpus.
 */
export function drainOutcome(
  isDry: boolean,
  candidates: number,
  fetched: number,
  written: number
): 'skip' | 'ok' | 'failed' {
  if (isDry || candidates === 0) return 'skip';
  if (written > 0) return 'ok';
  // Nothing was fetched to write. The rows needed a body and the source had none to give - the postings are gone
  // from the board, which is the normal end state of a backlog that is older than the listings. That is not a
  // failed drain, and calling it one is how an alert becomes noise (breezy, 22 Dec: 1,129 rows needed a body,
  // 2,493 postings fetched, 0 had a body to write).
  return fetched === 0 ? 'ok' : 'failed';
}

/** Everything the exit code is allowed to look at, so the rule can be tested without a database. */
export interface DrainState {
  isDry: boolean;
  /** Rows needing a body across the boards this fire visited, minus the ones a board refused. */
  candidates: number;
  /** Postings that came back from the source at all. Zero means no board carrying the candidates was read. */
  fetched: number;
  /** Rows with a body in hand, ready to write. */
  attempted: number;
  written: number;
  /** Sources a domain refused this fire. */
  blocked: number;
}

/**
 * The fire's verdict as an exit code. One place decides it, in this order:
 *
 *   1. A refusal outranks everything. It is the only state where the source never got to answer, and hiding it
 *      behind a write failure is how rippling's 403 stayed invisible on a run that was already red.
 *   2. Bodies in hand and none landed is the write defect and stays loud (`drainOutcome`'s 'failed').
 *   3. Candidates, nothing fetched, no refusal: the fire never reached them. Coverage, and it has its own code
 *      because at 54 of 1,090 boards a fire it is the normal state of a breezy fire, not a fault.
 *   4. Otherwise OK, including the backlog that has aged out of its listing - fetched postings with no body is
 *      an end state, not a failure.
 *
 * Out of time (6) is decided by the deadline path before this is reached, because that fire still has work it
 * chose to stop on rather than work it could not reach.
 */
export function drainExitCode(state: DrainState): number {
  if (state.blocked > 0) return EXIT.blocked;
  if (drainOutcome(state.isDry, state.candidates, state.attempted, state.written) === 'failed') {
    return EXIT.writeFailed;
  }
  if (!state.isDry && state.candidates > 0 && state.fetched === 0) return EXIT.nothingReached;
  return EXIT.ok;
}

/** What one board's outcome may do to the run's block flag. */
export type BoardOutcome = 'refused' | 'failed' | 'written';

/**
 * The block flag a board leaves behind for the next board.
 *
 * A per-board outcome may end the board, never the source. Rippling's expo answers 403 on the v2 board API, the
 * adapter falls back to v1, v1 carries no body for any posting, and the adapter refuses the board with
 * `noBodyAtSource`. That 403 was still set when the loop reached the next board, so the source stopped after one of
 * its 495 boards: 494 never visited, 0 written, and rippling's 1,815 body-less rows could not drain at any cadence.
 * The board answered us - it gave a listing, it just carried no body - so the 403 it raised is spent.
 *
 * A 429 or a 503 is the host telling us to stop, and it survives a refusal: that is the one case where the board's
 * own answer does not overrule the transport. A board answering with a listing and no body is not the host telling
 * us to stop.
 *
 * The general lesson, which is why this is a function and not an `if` inside the catch: the exit code must describe
 * what the source did, not what its first board did. Any per-board outcome that ends a source encodes an assumption
 * about every board behind it, and this one had stopped being true for 494 of them.
 */
export function blockAfterBoard(blocked: string | null, outcome: BoardOutcome): string | null {
  if (outcome !== 'refused') return blocked;
  // Any status, not just 403. The adapter only says `noBodyAtSource` after it has read the board and found that no
  // posting it still needs carries a usable body - the list answered, so whatever status accompanied the attempt
  // (a 403 on the v2 API, a 429 on the first try before the fallback) was not the end of the story. A refusal fires
  // when the source refused or the fetch failed; a successful fetch that returned no body is "nothing to fetch".
  // Measured 22 Dec on the 55-board pass: three boards (Riveter Defense 5 postings, Canada Rocket Company 13, Expo
  // 15) still landed as blocked because the flag survived, and none of them had refused anything.
  return null;
}

/**
 * Stored rows for one board, with the body read from BOTH places it can live.
 *
 * job_descriptions is where the pipeline writes a body, but jobs.description still holds one for ~22,649 active
 * rows - the python path writes it there and nothing moved it - and the reader shows that column first. Reading
 * only the table made this script count those rows as missing (they would be fetched again for a body they
 * already have) and made its "still missing" figure the no-row count rather than the true hole, which is a
 * different number by exactly that population. A row is missing only when neither place has any text.
 */
async function loadStoredRows(supabase: SupabaseClient, sourceId: string): Promise<Map<string, StoredRow>> {
  const out = new Map<string, StoredRow>();
  let from = 0;
  const pageSize = 1000;
  while (true) {
    const { data, error } = await supabase
      .from('jobs')
      .select('id, source_job_id, title, posted_at, first_seen_at, scoring_inputs, category, description, company')
      .eq('source_id', sourceId)
      .eq('is_active', true)
      // Ordered by id: PostgREST has no stable order without one, and an unordered range over a board
      // larger than a page can repeat or skip rows - which drops part of the backlog instead of failing.
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`jobs read failed for ${sourceId}: ${error.message}`);
    const rows = (data || []) as Array<{ id: string; source_job_id: string | null; title: string; posted_at: string | null; first_seen_at: string | null; description: string | null; company: string | null }>;
    for (const r of rows) if (r.source_job_id) out.set(r.source_job_id, { ...r, description: r.description ?? null, columnText: r.description ?? null, tableText: null, hasDescriptionRow: false });
    if (rows.length < pageSize) break;
    from += pageSize;
  }
  const ids = [...out.values()].map((r) => r.id);
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from('job_descriptions')
      .select('job_id, description_text')
      .in('job_id', ids.slice(i, i + 200));
    if (error) throw new Error(`job_descriptions read failed: ${error.message}`);
    for (const d of (data || []) as Array<{ job_id: string; description_text: string | null }>) {
      for (const row of out.values()) if (row.id === d.job_id) {
        // Keep whichever text is longer: a table row holding a 129-character snippet must not hide a full body
        // that only exists in the column, and vice versa.
        const tableText = d.description_text || '';
        row.description = tableText.trim().length >= (row.description || '').trim().length ? tableText : row.description;
        row.tableText = d.description_text;
        row.hasDescriptionRow = true;
      }
    }
  }
  return out;
}

/**
 * Fill a posting date the source only publishes on its detail endpoint. Guarded twice: the caller only offers
 * rows whose stored date is null, and the update itself carries `posted_at IS NULL`, so a row that already has a
 * date keeps it even if the source disagrees - the existing value is the one readers have been seeing.
 */
async function writePostedAt(supabase: SupabaseClient, fills: Array<{ id: string; posted_at: string }>): Promise<number> {
  let written = 0;
  for (const f of fills) {
    if (isDryRun) {
      written++;
      continue;
    }
    const { error } = await supabase.from('jobs').update({ posted_at: f.posted_at }).eq('id', f.id).is('posted_at', null);
    if (error) console.error(`   posted_at fill failed for ${f.id}: ${error.message}`);
    else written++;
  }
  return written;
}

/**
 * The update list a board's fetched postings produce, built in one place so it can be tested.
 *
 * It exists because a field dropped here is invisible: the first cut of the late-body fill built these rows from five
 * fields and dropped `scoring_inputs`, so the fill's guard read undefined in every real run and re-derived a value for
 * rows that already had one. A test that hands writeDescriptions a hand-built row cannot see that; this can.
 */
/**
 * One row shape for everything this script hands to `rowSkillsForIngest` (26 Dec 2026).
 *
 * It exists because the same shape was written out three times - the return type, the local array, and
 * `writeDescriptions`'s parameter - and adding a field to two of the three is what three CI rounds found. One type, and
 * every literal typed against it, so a field cannot be added at one call site and missed at another.
 */
export interface DescriptionUpdate {
  id: string;
  title: string;
  description: string;
  hasDescriptionRow: boolean;
  /** job_descriptions.description_text exactly as read. */
  storedText: string | null;
  /** jobs.description exactly as read, when there is any. */
  columnText?: string | null;
  /** The value already stored, so the late-body fill can skip a row that has one instead of re-deriving it. */
  scoring_inputs?: unknown;
  /** The row's category, which the derivation reads. */
  category?: string | null;
  /** The employer, so the employer-mention gate can fire on the skills derived from a late body. */
  company?: string | null;
}

export function descriptionUpdatesFor(
  jobs: ReadonlyArray<{ source_job_id?: string | null; description?: string | null; descriptionFull?: string | null }>,
  stored: Map<string, StoredRow>
): DescriptionUpdate[] {
  const updates: DescriptionUpdate[] = [];
  for (const job of jobs) {
    if (hasNoBodyAtAll(job.description)) continue;
    const row = stored.get(job.source_job_id ?? '');
    if (!row) continue; // not stored (new posting): the hourly ingest will insert it
    if (!mayWriteBody(row.description, job.description)) continue; // already has a body, or nothing longer came back
    // A snippet may be replaced only by text read from the posting itself. An adapter that could not reach the posting
    // returns its list text with a null descriptionFull, and that is another snippet, whatever its length.
    if (isSnippet(row.description) && job.descriptionFull === null) continue;
    updates.push({
      id: row.id,
      title: row.title,
      description: job.description as string,
      hasDescriptionRow: row.hasDescriptionRow,
      storedText: row.tableText ?? null,
      columnText: row.columnText ?? null,
      // Carried, not rebuilt: the fill's guard reads this, and an undefined here made the guard a no-op in a real run.
      scoring_inputs: row.scoring_inputs,
      category: row.category,
      // The employer, so the employer-mention gate can fire when the late body is read for skills (26 Dec 2026).
      company: row.company,
    });
  }
  return updates;
}

/** What the row may hold: the same store cap every adapter applies. A body inside the cap is written unchanged. */
function storedBody(text: string): string {
  return text.length <= DESCRIPTION_STORE_CHARS ? text : (cleanAndTruncateDescription(text) ?? '');
}

/**
 * The text and its length, in one object so that no write can set one without the other. A fill that left the old
 * `description_chars` behind kept the row counted as missing, and the feed went on labelling it from the old length.
 */
function bodyFields(text: string): { description_text: string; description_chars: number } {
  const body = storedBody(text);
  return { description_text: body, ...descriptionCharsField(body) };
}

export async function writeDescriptions(
  supabase: SupabaseClient,
  updates: DescriptionUpdate[]
): Promise<number> {
  let written = 0;
  // One row per job_id: a board can return the same posting twice (two locations under one requisition
  // id), and Postgres rejects the whole batch with "ON CONFLICT DO UPDATE cannot affect row a second
  // time" - which silently dropped every body on 14 of the first 30 workable boards.
  const byId = new Map<string, (typeof updates)[number]>();
  for (const u of updates) {
    const prev = byId.get(u.id);
    if (!prev || u.description.length > prev.description.length) byId.set(u.id, u);
  }
  const unique = [...byId.values()];
  for (let i = 0; i < unique.length; i += WRITE_BATCH) {
    const batch = unique.slice(i, i + WRITE_BATCH);
    if (isDryRun) {
      written += batch.length;
      continue;
    }
    const now = new Date().toISOString();
    // A caller that hands this function a row with a real body gets nothing written: the guard is not a caller's
    // promise, it is checked here, against both places a body can live.
    const writable = batch.filter((u) => mayWriteBody(u.storedText, u.description) && mayWriteBody(u.columnText, u.description));
    const fresh = writable.filter((u) => !u.hasDescriptionRow);
    const existing = writable.filter((u) => u.hasDescriptionRow);
    // Which rows actually took a body, by id. Skills are derived from the body, so they are written for those
    // rows and no others: a row whose description write was skipped must not carry skills its body does not
    // support.
    const wrote = new Set<string>();
    if (fresh.length) {
      // ignoreDuplicates makes ON CONFLICT DO NOTHING: an existing description can never be replaced, even one
      // that landed between this run's read and this write. select() returns only the rows actually inserted, so
      // a duplicate is neither replaced nor counted.
      const { data: inserted, error } = await supabase
        .from('job_descriptions')
        .upsert(fresh.map((u) => ({ job_id: u.id, ...bodyFields(u.description), updated_at: now })), {
          onConflict: 'job_id',
          ignoreDuplicates: true,
        })
        .select('job_id');
      if (!error) {
        for (const row of (inserted as Array<{ job_id: string }> | null) ?? []) wrote.add(row.job_id);
      } else {
        // One body the request could not carry (a lone surrogate out of a truncation, a raw control byte) fails the
        // WHOLE statement, so one bad row cost thirteen on workable huzzle on 22 Dec and the source reported 0
        // written. Retry this batch a row at a time: the good bodies land, the bad row is named, and the source's
        // count says how many landed instead of zero.
        console.error(`   job_descriptions insert failed (${error.message}); retrying ${fresh.length} row(s) one at a time`);
        for (const u of fresh) {
          const one = await supabase
            .from('job_descriptions')
            .upsert([{ job_id: u.id, ...bodyFields(u.description), updated_at: now }], {
              onConflict: 'job_id',
              ignoreDuplicates: true,
            })
            .select('job_id');
          if (one.error) {
            console.error(`   job_descriptions insert failed for ${u.id}: ${one.error.message}`);
            continue;
          }
          for (const row of (one.data as Array<{ job_id: string }> | null) ?? []) wrote.add(row.job_id);
        }
      }
    }
    for (const u of existing) {
      // The row exists and holds nothing, or a snippet. The guard is a compare-and-set on the exact text this run read:
      // null, the whitespace or the snippet that made the row a candidate. The previous form, .or('description_text.is.null,
      // description_text.eq.'), cannot match whitespace-only text, so a whitespace row would stay unfilled
      // forever and still be counted as written; the suite's whitespace fixture is what caught it.
      let fill = supabase
        .from('job_descriptions')
        .update({ ...bodyFields(u.description), updated_at: now })
        .eq('job_id', u.id);
      fill = u.storedText === null ? fill.is('description_text', null) : fill.eq('description_text', u.storedText);
      const { data: filled, error } = await fill.select('job_id');
      if (error) console.error(`   job_descriptions fill failed for ${u.id}: ${error.message}`);
      else for (const row of (filled as Array<{ job_id: string }> | null) ?? []) wrote.add(row.job_id);
    }
    for (const u of batch) {
      // Readers take jobs.description before the table's text, so a snippet left there would go on hiding the body that
      // just landed. Same guard: only while the column still holds exactly what this run read.
      if (!wrote.has(u.id) || !isSnippet(u.columnText)) continue;
      const { error } = await supabase
        .from('jobs')
        .update({ description: storedBody(u.description) })
        .eq('id', u.id)
        .eq('description', u.columnText as string);
      if (error) console.error(`   jobs.description fill failed for ${u.id}: ${error.message}`);
    }
    // Skills are derived from the body at write time in the ingest; keep the same rule here, for the rows that
    // actually took a body.
    for (const u of batch) {
      if (!wrote.has(u.id)) continue;
      const skills = rowSkillsForIngest({ title: u.title, description: u.description, company: u.company });
      const { error: skillErr } = await supabase.from('jobs').update({ skills }).eq('id', u.id);
      if (skillErr) console.error(`   skills update failed for ${u.id}: ${skillErr.message}`);
      // The score's inputs are derived from the body too, and a row whose body only arrives here kept a body and no
      // value: the scorer then fell back to the text forever. Derive only for a row that has none (17 Dec), and ask
      // that question before doing any extraction: the guard has to come first or the ordinary path pays for it.
      const late = scoringInputsForLateBody(u.scoring_inputs, {
        title: u.title,
        description: u.description,
        skills,
        category: u.category ?? undefined,
      });
      if (late.scoring_inputs) {
        const { error: siErr } = await supabase.from('jobs').update({ scoring_inputs: late.scoring_inputs }).eq('id', u.id);
        if (siErr) console.error(`   scoring_inputs fill failed for ${u.id}: ${siErr.message}`);
      }
    }
    written += wrote.size;
  }
  return written;
}

/**
 * One source's numbers. Named rather than inline because the deadline path and the signal path both have to be
 * able to print it: a run that is killed must still say what it did.
 */
type SourceSummary = {
  /** Boards read this fire. */
  boards: number;
  /** Boards the source has at all, so the line can say how much of it the fire reached. */
  boards_total: number;
  /** Board reads that threw. A fire where every fetch failed has candidates and no postings, which is why
   *  this is counted separately from a board that came back with nothing. */
  fetch_failed: number;
  /** Requests for one posting's own page that got no usable answer. */
  detail_failed: number;
  fetched: number;
  /** Rows needing a body: no text at all, plus the snippets counted on their own below. */
  candidates: number;
  /** The candidates that hold a snippet under the floor. */
  snippets: number;
  attempted: number;
  written: number;
  still_missing: number;
  posted_at_fillable: number;
  /** Rows a board actually offered a date for: the count the failure rule is about. */
  posted_at_fetched: number;
  posted_at_differs: number;
  posted_at_written: number;
  /** Postings whose fetch succeeded and carried no body: empty at the source, not a failure. */
  empty_at_source: number;
  /**
   * Rows a board refused to give a body for, because the fallback path carried none at all. Neither progress nor a
   * failure: the source has nothing for those rows this run, and writing empty rows instead is what the refusal
   * exists to stop. Counted separately so a source that only ever refuses does not read as a failed run.
   */
  refused_no_body: number;
  /** Boards that answered with a listing and no body, so a reader can tell a quiet source from an unreachable one. */
  boards_refused: number;
};

/** The line a source prints when it finishes - and the line it prints when the run runs out of time instead. */
function summaryLine(type: string, stats: SourceSummary): string {
  return (
    `--- ${type}: ${stats.boards} of ${stats.boards_total} boards visited, ${stats.fetched} postings fetched, ` +
    `${stats.candidates - stats.snippets} rows with no body found, ${stats.snippets} with a snippet, ${stats.attempted} had a body to write, ` +
    `${stats.written} ${isDryRun ? 'would be written' : 'written'}, ${stats.still_missing} still with no body anywhere, ` +
    `${stats.empty_at_source} came back with no body at the source` +
    (stats.fetch_failed ? `, ${stats.fetch_failed} board fetches failed` : '') +
    (stats.detail_failed ? `, ${stats.detail_failed} posting requests failed` : '') +
    (stats.boards_refused ? `, ${stats.boards_refused} boards answered with no body` : '') +
    (stats.refused_no_body ? `, ${stats.refused_no_body} refused by a board with no body at all` : '') +
    (POSTED_AT_FILL.has(type)
      ? `, ${stats.posted_at_fillable} rows had no posting date, ${stats.posted_at_fetched} dates fetched, ${stats.posted_at_written} ` +
        `${isDryRun ? 'would be filled' : 'filled'}, ${stats.posted_at_differs} differ and were left alone`
      : '')
  );
}

async function main() {
  const supabase = client();
  const emptyRuns: string[] = [];
  // Rows that needed a body and had none to fetch: printed, never fatal.
  const nothingToFetch: string[] = [];
  const blockedSources: string[] = [];
  // Migration 20270101m (row 335). Without the column the results are counted in the summary and not stored.
  let hasResultColumn: boolean | null = null;
  const summary: Record<string, SourceSummary> = {};

  // CI reserves five minutes for writes and the exit-6 summary before the job wall.
  const startedAt = Date.now();
  const wall = process.env.BACKFILL_DEADLINE_MS;
  const deadlineAt = wall === undefined
    ? startedAt + Number(valueOf('minutes') || 145) * 60_000
    : Number(wall);
  if (!Number.isFinite(deadlineAt)) throw new Error('Invalid backfill deadline');
  const boardReserveMs = wall === undefined ? 0 : BOARD_BUDGET_MS;
  let deadlineHit = false;

  /**
   * Print the numbers, whatever happened. A fire that is killed prints nothing and looks like a crash, so the
   * summary is emitted on the way out as well as at the end: the per-source lines, then the JSON on the last
   * stdout line, which is the line the workflow copies into the job summary. Human-readable reasons go to
   * stderr so they cannot displace it.
   */
  const emitSummary = (reason: string | null, printLines = true) => {
    if (printLines) for (const [type, stats] of Object.entries(summary)) console.log(summaryLine(type, stats));
    console.log('\nDone.', JSON.stringify(summary));
    if (reason) console.error(reason);
  };

  // GitHub cancels a job with SIGINT then SIGTERM, and a run that is killed used to lose its summary entirely:
  // four of nine sources printed nothing on 21 Dec and the run's total covered five sources. The numbers are
  // what the next fire resumes from, so they are printed before the process goes.
  let stopping = false;
  const onSignal = (signal: string) => {
    if (stopping) return;
    stopping = true;
    emitSummary(
      `\nSTOPPED by ${signal} before the run finished. Everything written so far is committed; the summary above ` +
        `is what this fire did, not what was left. Re-run to continue.`
    );
    process.exit(EXIT.outOfTime);
  };
  process.once('SIGINT', () => onSignal('SIGINT'));
  process.once('SIGTERM', () => onSignal('SIGTERM'));
  // Said out loud so a caller can know the handlers are installed instead of guessing from elapsed time. A test
  // that signals at a fixed delay is testing the runner's speed: the signal lands during tsx startup on a slow box
  // and the process dies by default action, which reads as a broken handler. On stderr, because stdout's last line
  // is a contract - the JSON summary - and a diagnostic belongs on the stream that has no contract.
  console.error('HANDLERS_READY');

  for (const type of sourcesToRun) {
    if (Date.now() >= deadlineAt) {
      // Out of time before this source started. Same state as the check between boards: one out-of-time path,
      // one exit code, and the reason on stderr says which of the two it was.
      deadlineHit = true;
      break;
    }
    const only = valueOf('only');
    const onlySet = only ? new Set(only.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) : null;
    const listed = loadSources(type).filter((s) => !onlySet || onlySet.has(buildSourceId(type, s.target)));
    const first = firstBoardFor(startedAt, listed.length);
    const boards = [...listed.slice(first), ...listed.slice(0, first)];
    const stats = (summary[type] = {
      boards: 0,
      boards_total: 0,
      fetch_failed: 0,
      detail_failed: 0,
      fetched: 0,
      candidates: 0,
      snippets: 0,
      attempted: 0,
      written: 0,
      still_missing: 0,
      posted_at_fillable: 0,
      posted_at_fetched: 0,
      posted_at_differs: 0,
      posted_at_written: 0,
      empty_at_source: 0,
      refused_no_body: 0,
      boards_refused: 0,
    });
    console.log(`\n=== ${type}: ${boards.length} boards${LIST_MODE.has(type) ? ' (list mode: 1 request per board)' : ' (detail mode: 1 request per posting)'}, starting at board ${first + 1}`);
    stats.boards_total = boards.length;

    // A board whose only need is a better snippet waits until every other board has had its turn: a row with no text at
    // all comes first. Some snippets are the whole posting, so those boards keep asking, with what is left of the fire.
    const waiting = new Set<SourceConfig>();
    if (hasResultColumn === null && boards.length > 0) {
      const { error } = await supabase.from('jobs').select(DESCRIPTION_FETCH_RESULT_COLUMN).limit(1);
      hasResultColumn = !error;
    }
    for (const source of boards) {
      if (blocked) break;
      if (MAX_BOARDS && stats.boards >= MAX_BOARDS) break;
      if (LIMIT && stats.written >= LIMIT) break;
      // The budget used to be checked only between sources, so a single source (oracle: 11 boards in 120
      // minutes) ran until the runner killed it and printed nothing. Checked between boards, it stops on its
      // own terms and still has time to say what it did.
      if (Date.now() + boardReserveMs >= deadlineAt) {
        deadlineHit = true;
        break;
      }

      const adapter = getAdapter(type as any);
      if (!adapter) {
        console.error(`   no adapter for ${type}`);
        break;
      }
      // A backfill run may take more per board than the hourly shard.
      (adapter as any).maxDetailFetchesPerBoard = PER_BOARD;

      const sourceId = buildSourceId(type, source.target);
      let stored: Map<string, StoredRow>;
      try {
        stored = await loadStoredRows(supabase, sourceId);
      } catch (err) {
        console.error(`   ${source.id}: ${(err as Error).message}`);
        continue;
      }
      const missing = [...stored.values()].filter((r) => hasNoBodyAtAll(r.description)).length;
      // A board can also be worth visiting only for dates: workable and breezy carry the date in the list payload,
      // but rows stored before that field was read (11 Dec 2026) are still null and an unchanged row is never
      // rewritten, so those boards have no bodyless rows left and would otherwise be skipped forever.
      const undated = POSTED_AT_FILL.has(type) ? [...stored.values()].filter((r) => !r.posted_at).length : 0;
      const snippets = [...stored.values()].filter((r) => isSnippet(r.description)).length;
      if (missing === 0 && undated === 0 && snippets === 0) continue; // nothing to do on this board, so do not even fetch it
      if (missing === 0 && undated === 0 && !waiting.has(source)) {
        waiting.add(source);
        boards.push(source); // back of the line; this loop reaches it again
        continue;
      }
      // The stored-row read also spent time. Recheck before counting or fetching this board.
      if (Date.now() + boardReserveMs >= deadlineAt) {
        deadlineHit = true;
        break;
      }
      const needed = missing + snippets;
      stats.candidates += needed;
      stats.snippets += snippets;
      stats.posted_at_fillable += undated;

      stats.boards++;
      // The adapter skips a posting it already has a real body for. A row with no text is left out of the map, so it
      // looks unseen and is fetched first; a row with a snippet is in it, so the adapter fetches it after those
      // (detailPriority) and never spends the budget on rows that are already complete - the bug QA caught on #1986.
      const knownForAdapter = new Map<string, any>();
      for (const [key, row] of stored) {
        if (hasNoBodyAtAll(row.description)) continue;
        if (REUSES_SHORT_TEXT.has(type) && isSnippet(row.description)) continue;
        knownForAdapter.set(key, {
          description: row.description,
          // careerplug fetches a known row again when this is missing, ahead of the rows with no body.
          posted_at: row.posted_at,
          salary_min: null,
          salary_max: null,
          currency: null,
          salary_period: null,
          salary_text: null,
        });
      }
      let jobs;
      // The adapter notes on this context how each posting's request ended, so a failed one is no longer invisible.
      const fetchCtx: FetchContext = { timeoutMs: BOARD_BUDGET_MS, knownJobs: knownForAdapter };
      const recordResults = async () => {
        const results = fetchCtx.descriptionResults;
        if (!results?.size) return;
        stats.detail_failed += countDescriptionResults(results).failed;
        if (!hasResultColumn || isDryRun) return;
        const error = await writeDescriptionFetchResults(supabase, sourceId, results);
        if (error) console.error(`   ${source.id}: description_fetch_result not recorded: ${error}`);
      };
      try {
        jobs = await adapter.fetchJobs(source, fetchCtx);
        await recordResults();
      } catch (err) {
        await recordResults();
        const refusal = err as Error & { noBodyAtSource?: boolean };
        if (refusal.noBodyAtSource) {
          // The board was read and carries no body for any posting it still needs. That is the source having nothing
          // for these rows, not a failed fetch, and it must not be counted as rows this run failed to fill: it gets
          // its own number, and the empty-run rule below subtracts it. The adapter's message says which shape the
          // refusal is - nothing at all, or text under the 400-character floor - so the log repeats it rather than
          // guessing.
          //
          // The block flag this board may have set is the board's, and the board answered: rippling's expo answers
          // 403 on the v2 API, the adapter falls back to v1, v1 carries no body, and the refusal is the conclusion.
          // Leaving the 403 set stopped the whole source after one board - 494 rippling boards never visited, and
          // rippling's 1,815 body-less rows could not drain at any cadence. A per-board outcome may end the board,
          // never the source.
          stats.refused_no_body += needed;
          stats.still_missing += missing;
          stats.boards_refused++;
          blocked = blockAfterBoard(blocked, 'refused');
          console.log(
            `   ${source.id}: refused, ${refusal.message}; ${needed} rows needed a body, nothing written, not a failure`
          );
          continue;
        }
        console.error(`   ${source.id}: fetch failed: ${(err as Error).message}`);
        stats.fetch_failed++;
        continue;
      }
      stats.fetched += jobs.length;
      // A posting whose fetch succeeded and carried no body is empty at the source, not a failed fetch.
      // Rippling measured ~43% of these on expo; if the share is high across the second-fetch sources,
      // the request count understates what the backfill costs per row it actually fills.
      stats.empty_at_source += jobs.filter((j) => hasNoBodyAtAll(j.description)).length;

      const updates = descriptionUpdatesFor(jobs, stored);
      stats.attempted += updates.length;
      stats.still_missing += missing - updates.filter((u) => hasNoBodyAtAll(u.storedText) && hasNoBodyAtAll(u.columnText)).length;

      // A source whose posting date only exists on the detail endpoint gets it in the same pass, from the
      // same response: no extra request. Fill-only - a row that already has a date is counted, never changed.
      const postedFills: Array<{ id: string; posted_at: string }> = [];
      if (POSTED_AT_FILL.has(type)) {
        for (const job of jobs) {
          const row = stored.get(job.source_job_id);
          if (!row || !job.posted_at) continue;
          const incoming = String(job.posted_at);
          if (!row.posted_at) {
            postedFills.push({ id: row.id, posted_at: clampPostingDate({ posted_at: incoming }, { ...row }).posted_at });
            continue;
          }
          const had = new Date(row.posted_at).getTime();
          const next = new Date(incoming).getTime();
          if (Number.isFinite(had) && Number.isFinite(next) && had !== next) stats.posted_at_differs++;
        }
      }

      if (updates.length) {
        const written = await writeDescriptions(supabase, updates);
        stats.written += written;
        console.log(
          `   ${source.id}: ${updates.length} attempted, ${written} ${isDryRun ? 'would be written' : 'written'} (${missing} missing and ${snippets} with a snippet before)`
        );
      }
      stats.posted_at_fetched += postedFills.length;
      if (postedFills.length) {
        stats.posted_at_written += await writePostedAt(supabase, postedFills);
        console.log(
          `   ${source.id}: ${postedFills.length} posting dates ${isDryRun ? 'would be' : ''} filled ` +
            `(${stats.posted_at_differs} rows with a different stored date left alone)`
        );
      }
      if (blocked) break;
    }

    console.log(summaryLine(type, stats));
    if (deadlineHit) break;
    // Rows a board refused are removed from the failure rule: the source has nothing for them, and failing the run
    // for that would make every fire red by construction on a source whose fallback carries no bodies.
    // THE GATE RULE (see drainOutcome above): every branch here tests an AVAILABLE count as well as a written one.
    // Exit 4 means one thing: bodies were fetched and not written. A source that fetched and found nothing to
    // write has not failed, it has found dead rows - it goes in its own line so the number is still visible, but it
    // does not fail the fire. The distinction has to be in the message too, or the next reader cannot tell which
    // case they are looking at.
    if (stats.candidates - stats.refused_no_body > 0 && stats.written === 0 && stats.attempted > 0) {
      emptyRuns.push(
        `${type} (${stats.candidates - stats.refused_no_body} rows needed a body, ${stats.attempted} fetched, ` +
          `${stats.written} written - fetched bodies were not written)`
      );
    } else if (stats.candidates - stats.refused_no_body > 0 && stats.written === 0) {
      nothingToFetch.push(
        // The fetched count is the run's, not a hardcoded 0: this branch is reached when postings came back and none
        // carried a body (31 fetched on the workable board, 0 with a body), and a line that said "0 fetched" beside a
        // summary line saying 31 is the kind of disagreement that makes a reader stop trusting both.
        `${type} (${stats.candidates - stats.refused_no_body} rows needed a body, ${stats.fetched} fetched, 0 written - nothing ` +
          'on the board to fill them with)'
      );
    } else if (stats.posted_at_fillable > 0 && stats.posted_at_written === 0 && stats.posted_at_fetched > 0) {
      // Same rule as the body, and the same distinction: dates were fetched and none was written is a failure;
      // rows that needed a date with no date on the board to read is dead-row debt, not a failed pass.
      emptyRuns.push(
        `${type} (${stats.posted_at_fillable} rows needed a posting date, ${stats.posted_at_fetched} fetched, ` +
          '0 filled - fetched dates were not written)'
      );
    } else if (stats.posted_at_fillable > 0 && stats.posted_at_written === 0) {
      nothingToFetch.push(
        `${type} (${stats.posted_at_fillable} rows needed a posting date, 0 fetched, 0 filled - nothing on the ` +
          'board to read a date from)'
      );
    }
    if (blocked) {
      // A refusal is a property of the host, not of the run. Record which source it stopped, reset, and let the
      // next source have its pass: six sources behind one blocked domain is how a nightly drain does nothing.
      blockedSources.push(`${type}: ${blocked}`);
      blocked = null;
    }
  }

  if (deadlineHit) {
    // Every source that has stats has already printed its line above, so this emits the JSON and the reason
    // only - one line per source in the log, not two.
    //
    // One out-of-time path, one exit code. This used to be two: exit 6 when the budget ran out between boards
    // and a second code when it ran out between sources. Nothing read the difference, and it made the case the
    // workflow most needs to see - a fire that stopped early - depend on which side of a source boundary the
    // clock landed. Both are "stopped, out of time" and both are EXIT.outOfTime.
    const attempted = Object.keys(summary).length;
    const where = attempted > 0 ? 'between boards inside a source' : 'before the first source';
    const left = attempted > 0 ? '' : ` Nothing was attempted: ${sourcesToRun.join(', ')} wait for the next fire.`;
    // How much of each source the fire never reached. A fire that stops at 23 of 138 oracle boards has written
    // what it could; the number the next fire resumes from is the boards it did not open.
    const neverVisited = Object.values(summary).reduce((n, s) => n + Math.max(0, s.boards_total - s.boards), 0);
    const coverage = neverVisited > 0 ? ` ${neverVisited} board(s) were never visited.` : '';
    emitSummary(
      `\nOUT OF TIME after ${Math.floor((Date.now() - startedAt) / 60_000)} minutes: stopped ${where}, not killed.` +
        ` Everything written is committed and the numbers above are this fire's; re-run to continue from here.${coverage}${left}`,
      false
    );
    process.exit(EXIT.outOfTime);
  }

  const totals = Object.values(summary).reduce(
    (acc, s) => ({
      candidates: acc.candidates + s.candidates,
      fetched: acc.fetched + s.fetched,
      attempted: acc.attempted + s.attempted,
      written: acc.written + s.written,
      // Rows a board refused are not work this run failed to do: the source has nothing for them. They stay out of
      // the outcome rule for the same reason they stay out of emptyRuns, or a fire whose only candidates were
      // refusals would read as a failed drain.
      refused: acc.refused + s.refused_no_body,
    }),
    { candidates: 0, fetched: 0, attempted: 0, written: 0, refused: 0 }
  );
  const code = drainExitCode({
    isDry: isDryRun,
    candidates: totals.candidates - totals.refused,
    fetched: totals.fetched,
    attempted: totals.attempted,
    written: totals.written,
    blocked: blockedSources.length,
  });
  if (nothingToFetch.length > 0) {
    // Visible, and not a failure: the number a reader needs, without the alarm that would teach them to ignore it.
    console.error(`\nNothing to fetch for ${nothingToFetch.length} source(s): ${nothingToFetch.join(', ')}. Not a failure.`);
  }

  if (code === EXIT.blocked) {
    // Checked before the write failure on purpose: a refused domain is the one state where the source never got to
    // answer, and a run that is already red for another reason is exactly where a 403 hides.
    emitSummary(
      `\nBLOCKED on ${blockedSources.length} source(s): ${blockedSources.join('; ')}. ` +
        `Those domains were not fetched further; everything else ran. Re-run to retry them.`,
      false
    );
    process.exit(code);
  }

  if (code === EXIT.writeFailed) {
    // A run that found rows to fill and wrote none is a failure, not a clean summary. This is the shape of
    // an ingest run that expires rows and prints success: silence must not read as done.
    // The number has to exist on the fire where things went wrong, which is exactly the fire where it used to go
    // missing: emit the summary before leaving, the same way the deadline and signal paths do.
    emitSummary(`\nNOT OK: these sources had rows that needed a body and wrote none: ${emptyRuns.join(', ')}`, false);
    process.exit(code);
  }

  if (code === EXIT.nothingReached) {
    // Coverage, not a defect. At 54 of 1,090 boards a fire this is the normal state of a breezy fire, and a code
    // that called it a failure would teach the next reader to ignore the one that is.
    const unreached = Object.entries(summary)
      .filter(([, s]) => s.candidates - s.refused_no_body > 0 && s.fetched === 0)
      .map(
        ([type, s]) =>
          `${type} (${s.candidates - s.refused_no_body} rows needed a body, 0 postings fetched, ` +
          `${s.boards} of ${s.boards_total} boards visited${s.fetch_failed ? `, ${s.fetch_failed} fetches failed` : ''})`
      );
    emitSummary(
      `\nNOTHING REACHED on ${unreached.length} source(s): ${unreached.join('; ')}. ` +
        'No posting came back and no domain refused: the fire ran out of boards before it ran out of rows, or the ' +
        'fetches failed. Coverage, not a failure.',
      false
    );
    process.exit(code);
  }
  emitSummary(null, false);
  if (isDryRun) {
    // A dry run fetches nothing, so it cannot know how many postings come back empty at the source.
    console.log('Dry run: nothing was fetched. "No body at the source" is measured on the apply run.');
  }
}

// Only run when invoked directly. Importing this module must not start a production backfill: the regression
// suite imports writeDescriptions to prove the fill-only guards, and an unguarded main() there would run the
// whole drain before a single assertion.
const isDirectRun = Boolean(process.argv[1]) && path.resolve(process.argv[1] as string) === path.resolve(__filename);
if (isDirectRun) {
  main().catch((err) => {
    console.error('backfill failed:', err);
    process.exit(EXIT.fatal);
  });
}
