// Row 385: the export of the title map is its source of truth, so it has to be exact, complete, private and restorable. Runs on
// a real Postgres engine with the repository's own table and migration. No network.
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { PGlite } from '@electric-sql/pglite';
import { BUCKET, describe, differences, MANIFEST, parse, readMap, restore, serialize, upload, type Manifest } from './export-job-function-title-map';
import { run as applySubjectRules, undo } from './apply-job-function-subject-rules';

const sql = (name: string) => fs.readFileSync(`supabase/migrations/${name}`, 'utf8');
const lit = (v: unknown) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`);

/** The few PostgREST calls these scripts make, as SQL. A missing column is an error in the answer, as it is there. */
function clientFor(db: PGlite) {
  return {
    from(table: string) {
      let head = '', tail = '', conflict = '', returning = '';
      const where: string[] = [];
      const q: any = {
        select: (cols: string) => (head ? (returning = ` returning ${cols}`) : (head = `select ${cols.replace('created_at', 'to_json(created_at)#>>\'{}\' as created_at')} from public.${table}`), q),
        update: (v: Record<string, unknown>) => ((head = `update public.${table} set ${Object.entries(v).map(([k, x]) => `${k} = ${lit(x)}`)}`), q),
        delete: () => ((head = `delete from public.${table}`), q),
        // The ledger insert (category_rewrite_runs), which an --apply now requires: without it the run refuses to
        // start, so this fake has to model the one table the record writes.
        insert: (v: Record<string, unknown>) => ((head = `insert into public.${table} (${Object.keys(v).join(', ')}) values (${Object.values(v).map((x) => (x !== null && typeof x === 'object' ? `${lit(JSON.stringify(x))}::jsonb` : lit(x))).join(', ')})`), q),
        upsert: (rows: Record<string, unknown>[], o: { ignoreDuplicates?: boolean }) => {
          const cols = Object.keys(rows[0]);
          head = `insert into public.${table} (${cols}) values ${rows.map((r) => `(${cols.map((c) => lit(r[c]))})`)}`;
          conflict = o.ignoreDuplicates ? ' on conflict do nothing' : ` on conflict (title_key) do update set ${cols.map((c) => `${c} = excluded.${c}`)}`;
          return q;
        },
        eq: (c: string, v: unknown) => (where.push(`${c} = ${lit(v)}`), q),
        gt: (c: string, v: unknown) => (where.push(`${c} > ${lit(v)}`), q),
        in: (c: string, v: unknown[]) => (where.push(`${c} in (${v.map(lit)})`), q),
        order: (c: string) => ((tail = ` order by ${c}`), q),
        limit: (n: number) => ((tail += ` limit ${n}`), q),
        // `.single()` is PostgREST's "one row or an error", and recordRunStart reads the run id from it.
        single: () => ({
          then: (ok: any, no: any) => q.then((r: any) => ({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error }), no),
        }),
        then: (ok: any, no: any) => db.query(head + conflict + (where.length ? ` where ${where.join(' and ')}` : '') + tail + returning)
          .then(({ rows }) => ({ data: rows, error: null }), (e) => ({ data: null, error: { message: e.message } })).then(ok, no),
      };
      return q;
    },
  };
}

async function database(withVersion: boolean) {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.jobs (id uuid PRIMARY KEY, title text, is_active boolean DEFAULT true, status text DEFAULT 'active');`);
  await db.exec(sql('20261220a_job_function_tables_capture.sql'));
  // An --apply writes its ledger row before it touches anything, so the table has to exist here.
  await db.exec(sql('20261213a_category_rewrite_runs.sql'));
  if (withVersion) await db.exec(sql('20270101p_job_function_title_map_rule_version.sql'));
  return db;
}

async function run() {
  const db = await database(false);
  const client = clientFor(db);
  // Two pages and a bit, with the characters that break naive exports, and two values the filter sheet does not have.
  await db.exec(`INSERT INTO public.job_function_title_map (title_key, category, section, rule)
    SELECT 'title ' || n, 'Sales', NULL, 'family:sales' FROM generate_series(1, 2300) n;
    INSERT INTO public.job_function_title_map (title_key, category, section, rule) VALUES
      ('développeur "full-stack"', 'Software/Internet/AI', 'Backend Engineering', 'pill:eng'), (E'a\\nline break \\\\ and \\t tab', NULL, NULL, 'unmapped'),
      ('安全工程师', 'Software/Internet/AI', NULL, NULL), ('chef', 'Hospitality', NULL, 'word'), ('director of sales', 'Human Resource/Administrative/Legal', 'Human Resource', 'pill:hr');`);

  const old = await readMap(client);
  assert.deepStrictEqual([old.rows.length, old.hasRuleVersion], [2305, false], 'it works before the migration');

  // The migration labels what is there and rewrites no row.
  const versions = async () => (await db.query<{ v: string }>('SELECT DISTINCT xmin::text AS v FROM public.job_function_title_map ORDER BY 1')).rows;
  const before = await versions();
  await db.exec(sql('20270101p_job_function_title_map_rule_version.sql'));
  await db.exec(sql('20270101p_job_function_title_map_rule_version.sql'));
  assert.deepStrictEqual(await versions(), before);
  await db.exec(`INSERT INTO public.job_function_title_map (title_key, category) VALUES ('by hand', 'Sales')`);

  const { rows, hasRuleVersion } = await readMap(client);
  const manifest = describe(rows, hasRuleVersion, '2027-01-02T03:04:05.000Z');
  assert.deepStrictEqual(manifest.by_rule_version, { 'baseline-2027-01-01': 2305, '(not said)': 1 }, 'a writer that does not say is visible');
  assert.deepStrictEqual([manifest.rows, manifest.no_category, manifest.outside_the_taxonomy], [2306, 1, 1]);
  assert.strictEqual(manifest.by_rule['family:sales'], 2300);
  const text = serialize(rows);
  assert.strictEqual(manifest.sha256, createHash('sha256').update(text).digest('hex'));
  assert.strictEqual(serialize([...rows].reverse().map((r) => Object.fromEntries(Object.entries(r).reverse()) as typeof r)), text, 'the order of reading does not matter');
  assert.ok(!JSON.stringify(manifest).includes('développeur'), 'the public manifest holds no title');
  assert.deepStrictEqual(differences(parse(text), manifest), []);

  // One changed row, one missing row and one doubled row are each found.
  const changed = parse(text);
  changed[7] = { ...changed[7], category: 'Finance' };
  assert.match(differences(changed, manifest).join('\n'), /by_category Finance: 1, manifest 0[\s\S]*sha256/);
  assert.match(differences(parse(text).slice(1), manifest).join('\n'), /rows: 2305, manifest 2306/);
  assert.match(differences([...parse(text), rows[0]], manifest).join('\n'), /1 titles appear twice/);

  // Restore: into an empty table only, the whole of it, and the result is the same map.
  const fresh = await database(true);
  assert.deepStrictEqual(await restore(clientFor(fresh), parse(text), manifest, false), { rows: 2306, written: 0 });
  assert.strictEqual((await readMap(clientFor(fresh))).rows.length, 0);
  assert.deepStrictEqual(await restore(clientFor(fresh), parse(text), manifest, true), { rows: 2306, written: 2306 });
  assert.deepStrictEqual(differences((await readMap(clientFor(fresh))).rows, manifest), []);
  await assert.rejects(restore(clientFor(fresh), parse(text), manifest, true), /not empty/);
  await assert.rejects(restore(clientFor(await database(true)), changed, manifest, true), /not the one in the manifest/);
  await assert.rejects(restore(clientFor(await database(false)), parse(text), manifest, true), /20270101p/);

  // Upload: never to a public bucket, and never trusted until it has been read back.
  const files = new Map<string, Buffer>();
  const storage = (bucket: { public: boolean } | null, damage = false) => ({
    getBucket: async () => (bucket ? { data: bucket, error: null } : { data: null, error: { message: 'not found' } }),
    createBucket: async (_: string, o: { public: boolean }) => ((bucket = o), { error: null }),
    from: () => ({
      upload: async (name: string, body: Buffer) => (files.set(name, damage ? gzipSync(text.slice(0, text.lastIndexOf('\n', text.length - 2) + 1)) : body), { error: null }),
      download: async (name: string) => ({ data: new Blob([new Uint8Array(files.get(name)!)]), error: null }),
    }),
  });
  const file = gzipSync(text);
  await assert.rejects(upload({ ...client, storage: storage({ public: true }) }, manifest, file), /is public\. Nothing was uploaded/);
  assert.strictEqual(files.size, 0);
  await assert.rejects(upload({ ...client, storage: storage({ public: false }, true) }, manifest, file), /does not read back/);
  await upload({ ...client, storage: storage(null) }, manifest, file);
  assert.strictEqual(gunzipSync(files.get(manifest.file.slice(BUCKET.length + 1))!).toString('utf8'), text);

  // The writer says which version it is, and its undo puts the old one back.
  const log = `/tmp/title-map-${process.pid}.jsonl`;
  const quiet = console.log;
  console.log = () => {};
  await db.exec(`ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS job_function_category text`);
  await applySubjectRules(clientFor(db), { apply: true, log });
  const label = async () => (await db.query<any>(`SELECT category, rule, rule_version FROM public.job_function_title_map WHERE title_key = 'director of sales'`)).rows[0];
  assert.deepStrictEqual(await label(), { category: 'Sales', rule: 'shape:director', rule_version: 'title-rules-2027-01-01.v1' });
  await undo(clientFor(db), log);
  console.log = quiet;
  fs.rmSync(log);
  assert.deepStrictEqual(differences((await readMap(client)).rows, manifest), []);

  // Once the real export has been made, its manifest must be one this code would accept.
  if (fs.existsSync(MANIFEST)) {
    const real: Manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
    assert.match(real.sha256, /^[0-9a-f]{64}$/);
    for (const by of [real.by_category, real.by_rule, real.by_rule_version]) assert.strictEqual(Object.values(by).reduce((a, b) => a + b, 0), real.rows);
  }
  console.log('export of the title map: all passed');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
