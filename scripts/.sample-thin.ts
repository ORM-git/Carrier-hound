import fs from 'fs';
import { getAdapter } from './adapters';
import { setPoliteTiming } from './utils/polite-fetch';
import { DESCRIPTION_STUB_FLOOR } from './adapters/descriptionFetch';

const rows = JSON.parse(fs.readFileSync('/tmp/thin-sample.json', 'utf8')) as Array<{ src: string; source_job_id: string; best: number }>;
const bySource = new Map<string, Map<string, string[]>>();
for (const r of rows) {
  const board = r.source_job_id.slice(0, r.source_job_id.lastIndexOf('-'));
  if (!bySource.has(r.src)) bySource.set(r.src, new Map());
  const m = bySource.get(r.src)!;
  if (!m.has(board)) m.set(board, []);
  m.get(board)!.push(r.source_job_id);
}

setPoliteTiming({ minDomainIntervalMs: 0, retryBackoffMs: 0, challengeBackoffMs: 0, challengedHostIntervalMs: 0 });

(async () => {
  const results: Array<{ src: string; id: string; before: number; after: number | null }> = [];
  for (const [src, boards] of bySource) {
    const adapter = getAdapter(src as any);
    if (!adapter) { console.log(`${src}: no adapter`); continue; }
    let used = 0;
    for (const [board, ids] of boards) {
      if (used >= 3) break;
      used++;
      const cfg: any = { id: `${src}:${board}`, name: board, type: src, target: board, enabled: true };
      try {
        const jobs = await adapter.fetchJobs(cfg, { knownJobs: new Map(), timeoutMs: 60_000 } as any);
        const bySuffix = new Map<string, any>();
        for (const j of jobs as any[]) {
          const sid = String(j.source_job_id);
          bySuffix.set(sid, j);
          bySuffix.set(sid.slice(sid.lastIndexOf('-') + 1), j);
        }
        let matched = 0;
        for (const id of ids) {
          const j = bySuffix.get(id) || bySuffix.get(id.slice(id.lastIndexOf('-') + 1));
          if (j) matched++;
          results.push({ src, id, before: rows.find((r) => r.source_job_id === id)!.best, after: j ? String(j.description || '').trim().length : null });
        }
        console.log(`${src}/${board}: ${jobs.length} postings, matched ${matched}/${ids.length}`);
      } catch (e) {
        console.log(`${src}/${board}: fetch failed - ${(e as Error).message}`);
      }
    }
  }
  fs.writeFileSync('/tmp/thin-result.json', JSON.stringify(results, null, 1));
  const got = results.filter((r) => r.after !== null);
  const real = got.filter((r) => (r.after as number) >= DESCRIPTION_STUB_FLOOR);
  console.log(`\nsampled ${results.length}, matched ${got.length}, returned ${DESCRIPTION_STUB_FLOOR}+ chars: ${real.length}`);
  const bySrc = new Map<string, { n: number; real: number }>();
  for (const r of got) {
    const s = bySrc.get(r.src) || { n: 0, real: 0 };
    s.n++;
    if ((r.after as number) >= DESCRIPTION_STUB_FLOOR) s.real++;
    bySrc.set(r.src, s);
  }
  for (const [s, v] of bySrc) console.log(`  ${s}: ${v.real}/${v.n} at 400+`);
})();
