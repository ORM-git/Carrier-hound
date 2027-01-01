/**
 * scripts/test-backfill-drain.ts
 *
 * Regression suite for the description backfill's drain loop (scripts/backfill-job-descriptions.ts).
 *
 * The defect this exists to catch: the drain read its rows with `.range(offset, offset + BATCH_SIZE - 1)`
 * over the same predicate it writes rows out of. Filling a description removes that row from the
 * filter, so the result set shrank under an offset that kept growing and about half of every backlog
 * was never examined - while the run still printed "complete". The fixture below seeds 250 rows, all
 * of them matching the filter, which is more than two batches, and asserts every one is touched.
 *
 * The negative control at the bottom runs the old offset loop over the same fixture and asserts it
 * touches fewer than all of them. That is the proof the fixture catches the regression rather than
 * merely passing: revert the keyset paging and this suite fails.
 *
 * Run: npx tsx scripts/test-backfill-drain.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { backfillFromJobDescriptionsTable, STUB_DESCRIPTION_FILTER } from './backfill-job-descriptions';
import { writeDescriptions, hasNoBodyAtAll, isSnippet, mayWriteBody, firstBoardFor, FIRE_SLOT_MS, drainOutcome, drainExitCode, blockAfterBoard, EXIT, descriptionUpdatesFor } from './backfill-source-descriptions';

const BATCH_SIZE = 100;
const TOTAL = 250;

type Job = { id: string; title: string; company: string; category: string; description: string | null };

interface QueryLog {
  orders: Array<{ column: string; ascending: boolean }>;
  ranges: Array<[number, number]>;
  keyset: Array<{ column: string; value: unknown }>;
}

/**
 * A tiny stand-in for the Supabase client, covering exactly the builder calls this drain makes.
 * Rows are filtered by the same two predicates the real filter expresses: a null description, or the
 * legacy stub text. `update` mutates the row in place, which is what makes the shrinking-set defect
 * reproducible here at all.
 */
function createFakeClient(jobs: Job[], bodies: Map<string, string>) {
  const log: QueryLog = { orders: [], ranges: [], keyset: [] };
  const matches = (j: Job) =>
    j.description === null || j.description.includes('Apply directly via employer careers portal');

  function builder(table: string) {
    const state: {
      type: 'select' | 'update';
      payload?: Record<string, unknown>;
      gt?: { column: string; value: unknown };
      inIds?: string[];
      limit?: number;
    } = { type: 'select' };

    const run = () => {
      if (table === 'job_descriptions') {
        const ids = new Set(state.inIds || []);
        return {
          data: Array.from(bodies.entries())
            .filter(([jobId]) => ids.has(jobId))
            .map(([job_id, description_text]) => ({ job_id, description_text })),
          error: null,
        };
      }
      if (state.type === 'update') {
        const id = (state.payload?.__eqId as string) || '';
        const row = jobs.find((j) => j.id === id);
        if (row) {
          const { __eqId, ...fields } = state.payload as Record<string, unknown>;
          Object.assign(row, fields);
        }
        return { data: null, error: null };
      }
      let rows = jobs.filter(matches);
      rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      if (state.gt) rows = rows.filter((r) => String(r.id) > String(state.gt!.value));
      if (state.limit !== undefined) rows = rows.slice(0, state.limit);
      return { data: rows.map((r) => ({ ...r })), error: null };
    };

    const api: any = {
      select: () => api,
      or: () => api,
      order: (column: string, opts?: { ascending?: boolean }) => {
        log.orders.push({ column, ascending: opts?.ascending !== false });
        return api;
      },
      limit: (n: number) => {
        state.limit = n;
        return api;
      },
      range: (from: number, to: number) => {
        log.ranges.push([from, to]);
        state.limit = to - from + 1;
        return api;
      },
      gt: (column: string, value: unknown) => {
        log.keyset.push({ column, value });
        state.gt = { column, value };
        return api;
      },
      in: (_column: string, ids: string[]) => {
        state.inIds = ids;
        return api;
      },
      update: (payload: Record<string, unknown>) => {
        state.type = 'update';
        state.payload = payload;
        return api;
      },
      eq: (column: string, value: unknown) => {
        state.payload = { ...(state.payload || {}), __eqId: value };
        return api;
      },
      then: (resolve: (v: unknown) => void) => resolve(run()),
    };
    return api;
  }

  return { client: { from: builder } as any, log };
}

function seed() {
  const jobs: Job[] = Array.from({ length: TOTAL }, (_, i) => ({
    id: `job-${String(i).padStart(4, '0')}`,
    title: `Role ${i}`,
    company: `Company ${i}`,
    category: 'engineering',
    description: null,
  }));
  const bodies = new Map<string, string>(
    jobs.map((j) => [j.id, `Full description for ${j.id}. `.repeat(40)])
  );
  return { jobs, bodies };
}

/**
 * A stand-in for the Supabase client the source backfill writes through. It implements exactly the
 * three calls writeDescriptions makes, including the semantics that carry the safety property:
 * `upsert(..., { ignoreDuplicates: true })` is ON CONFLICT DO NOTHING, and the update applies only
 * where the stored text is null or empty.
 */
function createDescriptionStore(initial: Array<{ job_id: string; description_text: string | null }>) {
  const rows = new Map<string, string | null>(initial.map((r) => [r.job_id, r.description_text]));
  const log = { inserts: 0, fills: 0, replaced: 0, skillsFor: [] as string[], scoringFor: [] as string[] };
  /** description_chars as written, and the length of the text written beside it. */
  const chars = new Map<string, { chars: unknown; text: number }>();
  /** jobs.description updates, with the value each was guarded on. */
  const columnWrites: Array<{ id: string; from: unknown; to: string }> = [];
  /**
   * Runs when a fill is issued, before its conditions are evaluated - the window in which another run can land a body
   * on the same row. Without this the fake cannot reproduce the race the compare-and-set exists for, which is why
   * deleting the guard used to leave every case green.
   */
  let beforeFill: ((id: string) => void) | null = null;
  rows.set('job-raced', 'Body that arrived first.');
  // A row that was read as having no description row, and that another run inserts before this one's insert
  // lands. The insert is attempted and does not land, which is the case that separates "counted what was
  // attempted" from "counted what landed": without it fresh.length equals the number actually inserted.
  rows.set('job-insert-raced', 'Body inserted by another run first.');
  /**
   * Evaluates the shape of .or() the write path could plausibly use, so a guard written that way is a failing
   * assertion rather than a TypeError that aborts the suite. An unmodelled part throws on purpose.
   */
  const matchesOr = (expr: string, current: string | null): boolean =>
    expr.split(',').some((raw) => {
      const part = raw.trim();
      if (part === 'description_text.is.null') return current === null;
      if (part.startsWith('description_text.eq.')) return current === part.slice('description_text.eq.'.length);
      throw new Error(`fake client cannot evaluate or-condition: ${part}`);
    });
  const hasRealBody = (text: string | null | undefined) => Boolean(text && text.trim().length > 0);

  const client = {
    from(table: string) {
      return {
        upsert(payload: Array<{ job_id: string; description_text: string; description_chars?: number }>, opts?: { ignoreDuplicates?: boolean }) {
          const inserted: Array<{ job_id: string }> = [];
          for (const r of payload) {
            if (rows.has(r.job_id)) {
              if (!opts?.ignoreDuplicates) {
                if (hasRealBody(rows.get(r.job_id))) log.replaced++;
                rows.set(r.job_id, r.description_text);
                inserted.push({ job_id: r.job_id });
              }
              continue;
            }
            rows.set(r.job_id, r.description_text);
            chars.set(r.job_id, { chars: r.description_chars, text: r.description_text.length });
            log.inserts++;
            inserted.push({ job_id: r.job_id });
          }
          return { select: () => Promise.resolve({ data: inserted, error: null }) };
        },
        update(payload: { description?: string; description_text?: string; description_chars?: number; skills?: unknown; scoring_inputs?: unknown }) {
          // 'or' is here because the fake models the PostgREST or-expression the write path could use; without it the
          // predicate cannot be expressed at all and the suite aborts instead of failing.
          const conditions: Array<{ column: string; kind: 'eq' | 'is' | 'or'; value: unknown }> = [];
          const builder: any = {
            eq(column: string, value: unknown) {
              conditions.push({ column, kind: 'eq', value });
              return builder;
            },
            is(column: string, value: unknown) {
              conditions.push({ column, kind: 'is', value });
              return builder;
            },
            or(expr: string) {
              conditions.push({ column: 'description_text', kind: 'or', value: expr });
              return builder;
            },
            select() {
              if (table !== 'job_descriptions' || payload.description_text === undefined) {
                return Promise.resolve({ data: [], error: null });
              }
              const idCond = conditions.find((c) => c.column === 'job_id');
              const textCond = conditions.find((c) => c.column === 'description_text' && c.kind === 'eq');
              const isCond = conditions.find((c) => c.column === 'description_text' && c.kind === 'is');
              const orCond = conditions.find((c) => c.kind === 'or');
              const id = idCond?.value as string;
              if (beforeFill && id) beforeFill(id);
              if (!rows.has(id)) return Promise.resolve({ data: [], error: null });
              const current = rows.get(id) ?? null;
              const matches = textCond
                ? current === textCond.value
                : isCond
                  ? current === (isCond.value as string | null)
                  : orCond
                    ? matchesOr(String(orCond.value), current)
                    : true;
              if (!matches) return Promise.resolve({ data: [], error: null });
              if (hasRealBody(current)) log.replaced++;
              rows.set(id, payload.description_text as string);
              chars.set(id, { chars: payload.description_chars, text: (payload.description_text as string).length });
              log.fills++;
              return Promise.resolve({ data: [{ job_id: id }], error: null });
            },
            then(resolve: (v: { error: null }) => unknown) {
              if (table === 'jobs' && payload.description !== undefined) {
                columnWrites.push({
                  id: conditions.find((c) => c.column === 'id')?.value as string,
                  from: conditions.find((c) => c.column === 'description')?.value,
                  to: payload.description,
                });
              }
              if (table === 'jobs' && payload.skills !== undefined) {
                const id = conditions.find((c) => c.column === 'id')?.value as string;
                if (id) log.skillsFor.push(id);
              }
              if (table === 'jobs' && payload.scoring_inputs !== undefined) {
                const id = conditions.find((c) => c.column === 'id')?.value as string;
                if (id) log.scoringFor.push(id);
              }
              return Promise.resolve({ error: null }).then(resolve);
            },
          };
          return builder;
        },
      };
    },
  };
  return {
    client,
    rows,
    log,
    chars,
    columnWrites,
    setBeforeFill(fn: ((id: string) => void) | null) {
      beforeFill = fn;
    },
  };
}

let passed = 0;
let failed = 0;
function check(ok: boolean, message: string, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`  PASS ${message}`);
  } else {
    failed++;
    console.error(`  FAIL ${message}`, detail ?? '');
  }
}

async function run() {
  console.log('=== backfill drain: keyset pagination ===');
  const { jobs, bodies } = seed();
  const { client, log } = createFakeClient(jobs, bodies);

  const count = await backfillFromJobDescriptionsTable(client, { maxLimit: null, dryRun: false });

  const untouched = jobs.filter((j) => j.description === null);
  check(count === TOTAL, `drain reports ${TOTAL} rows backfilled (actual: ${count})`);
  check(untouched.length === 0, `every seeded row was touched (${untouched.length} left)`);
  check(
    log.ranges.length === 0,
    `the drain does not page with .range (saw ${log.ranges.length} range calls)`,
    log.ranges.slice(0, 3)
  );
  check(
    log.orders.every((o) => o.column === 'id' && o.ascending),
    'every read is ordered by id ascending',
    log.orders.slice(0, 3)
  );
  check(log.keyset.length > 0, `paging advances by keyset (${log.keyset.length} gt calls)`);
  check(
    STUB_DESCRIPTION_FILTER.includes('description.is.null'),
    'the drain and the test share one stub predicate'
  );

  // Negative control: the same fixture through the old offset loop. It must touch fewer than all
  // of them, which is what proves the assertions above are load-bearing.
  console.log('\n=== negative control: the old offset paging on the same fixture ===');
  const legacy = seed();
  let legacyCount = 0;
  let offset = 0;
  while (true) {
    const remaining = legacy.jobs.filter(
      (j) => j.description === null || j.description.includes('Apply directly via employer careers portal')
    );
    const batch = remaining.slice(offset, offset + BATCH_SIZE);
    if (batch.length === 0) break;
    for (const j of batch) {
      const body = legacy.bodies.get(j.id);
      if (body) {
        j.description = body;
        legacyCount++;
      }
    }
    offset += BATCH_SIZE;
    if (batch.length < BATCH_SIZE) break;
  }
  check(
    legacyCount < TOTAL,
    `the old offset paging leaves rows untouched on the same fixture (touched ${legacyCount} of ${TOTAL})`
  );

  // ---------------------------------------------------------------------------------------------
  // The fill-only guards on the workflow's own write path (scripts/backfill-source-descriptions.ts).
  // The daily cron calls that script, so its promise - it never replaces a description that already
  // exists - has to be proven here rather than asserted in a comment.
  // ---------------------------------------------------------------------------------------------
  console.log('\n=== write guards: the source backfill never replaces a body, and never shortens a snippet ===');

  const LONG_BODY = 'A full posting body that the adapter returned for this job. '.repeat(3);
  // A full body that STATES a requirement. The freeze rule refuses to store a derivation that says nothing, and
  // LONG_BODY - a body of pure blurb - is exactly that shape, so the cases that expect a scoring write need a body
  // that earns one. The case that keeps LONG_BODY is the one that proves the refusal.
  const REAL_BODY =
    'We are hiring a family support worker with at least 3 years of experience supporting families in a community ' +
    'setting. Fluency in Spanish and English is required, and the role includes home visits and intake work.';

  // A stored body at the floor: short, real, and never to be touched whatever comes back.
  const FLOOR_BODY = 'Body at the floor. '.repeat(22).slice(0, 400);

  // Candidacy. A snippet under the floor is a candidate since row 276, and a separate class: rows with no text come first.
  check(hasNoBodyAtAll(null), 'null counts as no body');
  check(hasNoBodyAtAll('   '), 'whitespace-only counts as no body');
  check(!hasNoBodyAtAll('Short text.'), 'a snippet is not counted as a row with no body');
  check(isSnippet('Short text.') && !isSnippet('   ') && !isSnippet(FLOOR_BODY), 'a snippet is text under the 400-character floor, and the floor itself is not');
  check(mayWriteBody('Short text.', LONG_BODY), 'a snippet may be replaced by longer text');
  check(!mayWriteBody(LONG_BODY, 'Short text.'), 'a snippet is never replaced by shorter text');
  check(!mayWriteBody('Short text.', 'Other text.'), 'nor by different text of the same length');
  check(!mayWriteBody('Short text.', 'Short text.      '), 'nor by the same text with padding');
  check(!mayWriteBody('Short text.', '   ') && !mayWriteBody(null, null), 'nothing is never written');
  check(!mayWriteBody(FLOOR_BODY, FLOOR_BODY + FLOOR_BODY), 'a body at the floor is never replaced, however long the other text is');

  const store = createDescriptionStore([
    { job_id: 'job-body', description_text: FLOOR_BODY },
    { job_id: 'job-space', description_text: '   ' },
    { job_id: 'job-space-2', description_text: '\n\t ' },
  ]);
  const written = await writeDescriptions(store.client as any, [
    { id: 'job-body', title: 'Has a body', description: FLOOR_BODY + FLOOR_BODY, hasDescriptionRow: true, storedText: FLOOR_BODY },
    { id: 'job-space', title: 'Whitespace one', description: LONG_BODY, hasDescriptionRow: true, storedText: '   ' },
    { id: 'job-space-2', title: 'Whitespace two', description: LONG_BODY, hasDescriptionRow: true, storedText: '\n\t ' },
    { id: 'job-absent', title: 'No row yet', description: LONG_BODY, hasDescriptionRow: false, storedText: null },
    { id: 'job-absent-2', title: 'No row yet either', description: LONG_BODY, hasDescriptionRow: false, storedText: null },
    { id: 'job-absent-3', title: 'No row yet either 2', description: LONG_BODY, hasDescriptionRow: false, storedText: null },
    // A row that appeared between the read and the write: hasDescriptionRow said false, but the store
    // already holds a body. The insert must not replace it.
    { id: 'job-raced', title: 'Raced', description: LONG_BODY, hasDescriptionRow: false, storedText: null },
    // The same race one level down: the row did not exist at read time and was inserted by another run
    // before this insert landed. Four inserts are attempted here and three land, so a count of attempts
    // cannot equal a count of writes.
    { id: 'job-insert-raced', title: 'Insert raced', description: LONG_BODY, hasDescriptionRow: false, storedText: null },
  ]);

  check(store.rows.get('job-body') === FLOOR_BODY, 'an existing body of 400 characters survives the run untouched');
  check(
    store.chars.size === 5 && [...store.chars.values()].every((c) => c.chars === c.text),
    `every body is stored with its own length (${[...store.chars].map(([id, c]) => `${id} ${c.chars}/${c.text}`).join(', ')})`
  );
  check(store.rows.get('job-space') === LONG_BODY, 'a whitespace-only description gets filled');
  check(store.rows.get('job-space-2') === LONG_BODY, 'whitespace made of a newline and a tab is filled too');
  check(store.rows.get('job-absent') === LONG_BODY, 'a row with no description row at all gets inserted');
  check(store.rows.get('job-absent-2') === LONG_BODY, 'a second row with no description row gets inserted');
  check(store.rows.get('job-insert-raced') === 'Body inserted by another run first.', 'an insert that loses the race leaves the landed body alone');
  check(store.rows.get('job-raced') === 'Body that arrived first.', 'an insert that loses a race does not replace the body that landed first');
  check(store.log.replaced === 0, `nothing was replaced (replacements seen: ${store.log.replaced})`);
  // Five rows took a body: three inserts landed and two fills landed. Four inserts were attempted and two
  // fills were attempted, so attempted (6) and landed (5) differ by exactly the row that lost the race, and
  // neither fresh.length alone (4) nor fresh.length plus fills (6) can produce 5.
  check(written === 5, `five bodies counted as written; the two that lost a race are not (actual: ${written})`);
  // Skills are derived from the body, so they follow the write: the two rows that took a body get them, and the row that
  // already had one and the row that lost the insert race do not - their cards would otherwise show skills their stored
  // description does not support.
  check(
    [...store.log.skillsFor].sort().join(',') === 'job-absent,job-absent-2,job-insert-raced,job-space,job-space-2'.replace('job-insert-raced','job-absent-3'),
    `skills written only for the rows that took a body (actual: ${store.log.skillsFor.join(',') || 'none'})`
  );

  // The compare-and-set, tested rather than assumed. A row was read as holding nothing, and another run lands a real
  // body before this one's fill is issued. The fill is guarded on the exact text that was read, so it must not land -
  // and deleting that guard must turn this red, which is what the reviewer checked by hand and the suite did not.
  {
    const raceStore = createDescriptionStore([{ job_id: 'job-late', description_text: null }]);
    raceStore.setBeforeFill((id) => {
      if (id === 'job-late') raceStore.rows.set('job-late', 'Body that landed between read and write.');
    });
    const raced = await writeDescriptions(raceStore.client as any, [
      { id: 'job-late', title: 'Late', description: LONG_BODY, hasDescriptionRow: true, storedText: null },
    ]);
    check(
      raceStore.rows.get('job-late') === 'Body that landed between read and write.',
      'a body that landed between the read and the write is not overwritten by the fill'
    );
    check(raced === 0, `a fill that lost the race is not counted as written (actual: ${raced})`);
    check(raceStore.log.replaced === 0, `nothing was replaced in the race (replacements seen: ${raceStore.log.replaced})`);
  }

  // Row 276: a snippet gives way to longer text, by the same compare-and-set, and only to longer text.
  {
    const SNIPPET = 'We are hiring. Apply on our careers site.';
    const snips = createDescriptionStore([
      { job_id: 'snip-long', description_text: SNIPPET },
      { job_id: 'snip-short', description_text: LONG_BODY },
      { job_id: 'snip-late', description_text: SNIPPET },
      { job_id: 'snip-column', description_text: null },
      { job_id: 'column-body', description_text: null },
    ]);
    snips.setBeforeFill((id) => {
      if (id === 'snip-late') snips.rows.set('snip-late', REAL_BODY);
    });
    const n = await writeDescriptions(snips.client as any, [
      { id: 'snip-long', title: 'A', description: REAL_BODY, hasDescriptionRow: true, storedText: SNIPPET },
      { id: 'snip-short', title: 'B', description: SNIPPET, hasDescriptionRow: true, storedText: LONG_BODY },
      { id: 'snip-late', title: 'C', description: LONG_BODY, hasDescriptionRow: true, storedText: SNIPPET },
      { id: 'snip-column', title: 'D', description: REAL_BODY, hasDescriptionRow: true, storedText: null, columnText: SNIPPET },
      { id: 'column-body', title: 'E', description: FLOOR_BODY + FLOOR_BODY, hasDescriptionRow: true, storedText: null, columnText: FLOOR_BODY },
    ]);
    check(snips.rows.get('snip-long') === REAL_BODY, 'a snippet is replaced by the longer body');
    check(snips.rows.get('snip-short') === LONG_BODY, 'a shorter text never shrinks what is stored');
    check(snips.rows.get('snip-late') === REAL_BODY, 'a body that landed after the read is not overwritten by a snippet upgrade');
    check(snips.rows.get('snip-column') === REAL_BODY, 'a snippet in jobs.description is work too, and the body lands in the table');
    check(
      snips.columnWrites.length === 1 && snips.columnWrites[0].id === 'snip-column' && snips.columnWrites[0].from === SNIPPET && snips.columnWrites[0].to === REAL_BODY,
      `and the column readers see first is moved off the snippet, guarded on its exact text (${JSON.stringify(snips.columnWrites.map((w) => w.id))})`
    );
    check(snips.rows.get('column-body') === null, 'a real body that lives only in jobs.description is left alone');
    check(n === 2, `only the two that landed are counted (actual: ${n})`);
    check(snips.chars.get('snip-long')?.chars === REAL_BODY.length, 'the new length is stored with the new text, so the row stops counting as a snippet');
  }

  // Only the posting's own page may replace a snippet. Oracle returns its list text when it did not open the posting, and
  // says so with a null descriptionFull; a longer list text is still list text.
  {
    const row = { id: 'id', title: 'T', posted_at: null, description: 'Teaser.', tableText: 'Teaser.', columnText: null, hasDescriptionRow: true };
    const built = (job: Record<string, unknown>) => descriptionUpdatesFor([{ source_job_id: 'j', ...job }], new Map<string, any>([['j', row]]));
    check(built({ description: LONG_BODY, descriptionFull: null }).length === 0, 'list text never replaces a snippet, however much longer it is');
    check(built({ description: LONG_BODY, descriptionFull: LONG_BODY }).length === 1, "text from the posting's own page does");
    check(built({ description: LONG_BODY })[0]?.storedText === 'Teaser.', 'the guard carries the exact stored text');
    const nullRow = { ...row, description: '', tableText: null };
    check(
      descriptionUpdatesFor([{ source_job_id: 'j', description: LONG_BODY }], new Map<string, any>([['j', nullRow]]))[0]?.storedText === null,
      'a null body is carried as null: as an empty string its guard matched no row and the fill never landed'
    );
  }

  // Every backfill that writes the text writes its length. Read from source: the two oracle scripts run on import.
  {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const bare = fs
      .readdirSync(dir)
      .filter((f) => /^backfill-.*\.ts$/.test(f))
      .flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').map((line, i) => ({ at: `${f}:${i + 1}`, line })))
      .filter(({ line }) => /\.(upsert|update)\(.*description_text:/.test(line) && !line.includes('descriptionCharsField('));
    check(bare.length === 0, `no backfill writes description_text without description_chars (${bare.map((b) => b.at).join(', ') || 'none'})`);
  }

  // The starting board. 23 of 138 is oracle's measured reach in one fire (28 Dec 2026).
  {
    const reached = (fires: number[]) => {
      const seen = new Set<number>();
      for (const fire of fires) {
        const first = firstBoardFor(1_798_761_600_000 + fire * FIRE_SLOT_MS, 138);
        for (let i = 0; i < 23; i++) seen.add((first + i) % 138);
      }
      return seen.size;
    };
    const week = Array.from({ length: 56 }, (_, i) => i);
    check(reached(week.slice(0, 16)) === 138, `two days of fires open every oracle board (actual: ${reached(week.slice(0, 16))} of 138)`);
    check(reached(week.filter((i) => i % 3 === 0)) === 138, `so does a week in which two fires in three are dropped (actual: ${reached(week.filter((i) => i % 3 === 0))} of 138)`);
    check(firstBoardFor(Date.now(), 0) === 0 && firstBoardFor(Date.now(), 1) === 0, 'a source with no board or one board starts at the top');
  }

  // A run that writes nothing must not report success. The failure this covers: an apply run that attempted writes and
  // completed none printed the same "Done." as a run that finished the corpus.
  check(drainOutcome(true, 250, 250, 0) === 'skip', 'a dry run is a skip even with candidates, because it wrote nothing on purpose');
  check(drainOutcome(false, 0, 0, 0) === 'skip', 'a run with nothing to attempt is a skip, not a failure');
  check(drainOutcome(false, 250, 250, 249) === 'ok', 'a run that wrote anything is ok, even if a row lost a race');
  check(
    drainOutcome(false, 250, 13, 0) === 'failed',
    'bodies were fetched and none was written - the workable case, 22 Dec: 13 attempted, 0 written'
  );
  check(
    drainOutcome(false, 250, 0, 0) === 'ok',
    'nothing was fetched to write - the breezy case, 22 Dec: 1,129 rows needed a body, 0 had one to fetch. Dead rows, not a failed drain'
  );

  // The exit code, which is what a reader of the run actually sees. Four states used to leave as one red: a source
  // whose postings aged out of its listing, a source whose bodies failed to write, a refused domain and a fire that
  // never reached its boards all exited 4, so the one that is a defect was indistinguishable from the two that are
  // not. Each case below is the shape of a fire that happened on 21-22 Dec 2026, except the coverage case, which is
  // the shape a fire produces when it reaches none of its boards.
  const base = { isDry: false, candidates: 0, fetched: 0, attempted: 0, written: 0, blocked: 0 };
  check(
    drainExitCode({ ...base, candidates: 13, fetched: 13, attempted: 13, written: 13 }) === EXIT.ok,
    'a fire that wrote what it found is ok'
  );
  check(
    drainExitCode({ ...base, candidates: 1129, fetched: 2493, attempted: 0, written: 0 }) === EXIT.ok,
    'breezy 22 Dec: 1,129 rows needed a body, 2,493 postings fetched, none carried one - an end state, exit 0, not a red run'
  );
  check(
    drainExitCode({ ...base, candidates: 1705, fetched: 38417, attempted: 13, written: 0 }) === EXIT.writeFailed,
    'workable 22 Dec: 1,705 rows needed a body, 38,417 postings fetched, 13 had one, 0 written - the write defect, and it must stay loud'
  );
  check(
    drainExitCode({ ...base, candidates: 6, fetched: 0, attempted: 0, written: 0, blocked: 1 }) === EXIT.blocked,
    'a refused domain is exit 3'
  );
  check(
    drainExitCode({ ...base, candidates: 13, fetched: 13, attempted: 13, written: 0, blocked: 1 }) === EXIT.blocked,
    'a refusal outranks a write failure, so rippling stops hiding behind a run that is already red'
  );
  check(
    drainExitCode({ ...base, candidates: 1705, fetched: 0, attempted: 0, written: 0 }) === EXIT.nothingReached,
    'candidates, nothing fetched, no refusal - coverage, exit 5, not a failure'
  );
  check(
    drainExitCode({ ...base, isDry: true, candidates: 1705, fetched: 0, attempted: 0, written: 0 }) === EXIT.ok,
    'a dry run never reached anything on purpose, so it is not coverage'
  );
  // A per-board outcome may end the board, never the source. Rippling's expo is the case: the v2 API answers 403,
  // the adapter falls back to v1, v1 carries no body, and the adapter refuses the board. The 403 stayed set, so the
  // source stopped after 1 of its 495 boards and its 1,815 body-less rows could not drain at any cadence.
  const ripplingBlock = 'HTTP 403 from https://ats.rippling.com/api/v2/board/expo/jobs?page=0';
  check(
    blockAfterBoard(ripplingBlock, 'refused') === null,
    'rippling expo: the 403 this board raised is spent once the board answers with a bodyless listing, so the next of its 494 boards is visited'
  );
  check(
    blockAfterBoard('HTTP 429 from https://ats.rippling.com/api/v2/board/expo/jobs', 'refused') === null,
    'a refusal clears any status: the adapter only refuses after reading the board, so a 429 on the first attempt did not stop the list answering'
  );
  check(
    blockAfterBoard(ripplingBlock, 'refused') === null &&
      blockAfterBoard('HTTP 503 from https://ats.rippling.com/', 'refused') === null,
    'a board that answers with empty bodies produces zero blocks - Riveter Defense, Canada Rocket Company and Expo, 22 Dec'
  );
  check(
    blockAfterBoard(ripplingBlock, 'failed') === ripplingBlock,
    'a failed board does not clear a block: only an answer does'
  );
  check(blockAfterBoard(null, 'refused') === null, 'a refusal with no block behind it leaves nothing behind');

  // Every verdict needs its own code, and that is a property of the set rather than of any pair: comparing the
  // literals to each other is a comparison the compiler can prove apart and rejects (TS2367). Ask the object for its
  // values as numbers and count them.
  const codes: number[] = Object.values(EXIT);
  check(
    new Set(codes).size === codes.length,
    `every verdict has its own code - one shared code is the defect this replaced (codes: ${codes.join(', ')})`
  );

  // The late-body fill, at the write path a real run uses. Keeper-measured on the first cut: the updates array was
  // built from five fields and dropped scoring_inputs, so the guard read undefined and re-derived a value for rows that
  // already had one. These two cases are the ones that would have caught it.
  {
    const valued = createDescriptionStore([{ job_id: 'job-valued', description_text: null }]);
    await writeDescriptions(valued.client as any, [
      {
        id: 'job-valued',
        title: 'Support Worker',
        description: LONG_BODY,
        hasDescriptionRow: true,
        storedText: null,
        scoring_inputs: { v: 1, skills: ['spanish'], requiredYearsMin: 3 },
        category: 'other',
      },
    ]);
    check(valued.rows.get('job-valued') === LONG_BODY, 'a row with a body arriving late still takes the body');
    check(
      valued.log.scoringFor.length === 0,
      `a row that already carries a value gets no scoring write at all (actual: ${valued.log.scoringFor.join(',') || 'none'})`
    );

    const empty = createDescriptionStore([{ job_id: 'job-empty', description_text: null }]);
    await writeDescriptions(empty.client as any, [
      { id: 'job-empty', title: 'Support Worker', description: REAL_BODY, hasDescriptionRow: true, storedText: null, scoring_inputs: null, category: 'other' },
    ]);
    check(
      empty.log.scoringFor.join(',') === 'job-empty',
      `a row with no value and a full body gets one at the fill (actual: ${empty.log.scoringFor.join(',') || 'none'})`
    );

    // The freeze rule, at the same write path: a full body that states no requirement must leave the row null rather
    // than store a claim that it requires nothing, which would win over every later body.
    const emptyBlurb = createDescriptionStore([{ job_id: 'job-empty-blurb', description_text: null }]);
    await writeDescriptions(emptyBlurb.client as any, [
      { id: 'job-empty-blurb', title: 'Support Worker', description: LONG_BODY, hasDescriptionRow: true, storedText: null, scoring_inputs: null, category: 'other' },
    ]);
    check(
      emptyBlurb.log.scoringFor.length === 0,
      `a full body that states no requirement gets no value stored (actual: ${emptyBlurb.log.scoringFor.join(',') || 'none'})`
    );

    const stub = createDescriptionStore([{ job_id: 'job-stub', description_text: null }]);
    await writeDescriptions(stub.client as any, [
      { id: 'job-stub', title: 'Internships', description: 'Short summary.', hasDescriptionRow: true, storedText: null, scoring_inputs: null, category: 'other' },
    ]);
    check(stub.log.scoringFor.length === 0, `a body under the floor is never derived from (actual: ${stub.log.scoringFor.join(',') || 'none'})`);
  }

  // The builder a real run uses, not a hand-built row: this is the case that would have caught the dropped field.
  {
    const stored = new Map<string, any>([
      ['j-valued', { id: 'id-valued', title: 'Support Worker', posted_at: null, description: null, hasDescriptionRow: true, scoring_inputs: { v: 1, skills: ['spanish'], requiredYearsMin: 3 }, category: 'other' }],
      ['j-empty', { id: 'id-empty', title: 'Internships', posted_at: null, description: null, hasDescriptionRow: true, scoring_inputs: null, category: 'other' }],
    ]);
    const built = descriptionUpdatesFor(
      [
        { source_job_id: 'j-valued', description: LONG_BODY },
        { source_job_id: 'j-empty', description: LONG_BODY },
      ],
      stored
    );
    check(built.length === 2, `the builder keeps both candidates (actual: ${built.length})`);
    check(
      built[0]?.scoring_inputs !== undefined && built[0]?.scoring_inputs !== null,
      'the builder carries the stored value through, so the guard can see it'
    );
    check(built[0]?.category === 'other', 'the builder carries the category through too');
    check(built[1]?.scoring_inputs === null, 'and carries an absent value as absent, not as undefined');
  }

  // End to end through both halves: the builder's rows into the write path. The keeper found by hand that mutating
  // the builder to drop scoring_inputs left "a row that already carries a value gets no scoring write" green, because
  // that case hand-builds its row. This one cannot pass unless the two halves agree.
  {
    const store = createDescriptionStore([
      { job_id: 'job-with-value', description_text: null },
      { job_id: 'job-no-value', description_text: null },
    ]);
    const stored = new Map<string, any>([
      ['src-with-value', { id: 'job-with-value', title: 'Support Worker', posted_at: null, description: null, hasDescriptionRow: true, scoring_inputs: { v: 1, skills: ['spanish'], requiredYearsMin: 3 }, category: 'other' }],
      ['src-no-value', { id: 'job-no-value', title: 'Internships', posted_at: null, description: null, hasDescriptionRow: true, scoring_inputs: null, category: 'other' }],
    ]);
    const updates = descriptionUpdatesFor(
      [
        { source_job_id: 'src-with-value', description: REAL_BODY },
        { source_job_id: 'src-no-value', description: REAL_BODY },
      ],
      stored
    );
    const wrote = await writeDescriptions(store.client as any, updates);
    check(wrote === 2, `both rows take a body (actual: ${wrote})`);
    check(
      store.log.scoringFor.join(',') === 'job-no-value',
      `exactly one scoring write, on the row that had none (actual: ${store.log.scoringFor.join(',') || 'none'})`
    );
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
