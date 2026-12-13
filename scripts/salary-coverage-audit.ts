#!/usr/bin/env tsx
/**
 * Salary coverage audit: source silence vs parser gap.
 *
 * Issues doc row 22. A single coverage percentage cannot tell you whether the parser is broken or the
 * source simply does not publish pay, and reading it as a parse failure has already led to a wrong
 * promise about how many rows extraction could win. This command measures both sides separately for
 * every adapter: what the raw list response carries, and what the adapter produced from it.
 *
 *   published_parsed    source published pay, adapter read it
 *   published_unparsed  source published pay, adapter read nothing   <- the only parser bug
 *   source_silent       source published no pay field at all
 *   unverified          payload is not JSON we can inspect (XML, RSS, HTML)
 *
 * Usage:
 *   npx tsx scripts/salary-coverage-audit.ts                 # 8 boards per adapter
 *   npx tsx scripts/salary-coverage-audit.ts --per 15 --budget 180
 *   npx tsx scripts/salary-coverage-audit.ts --types ashby,greenhouse --json
 */

import fs from 'fs';
import path from 'path';
import { getAdapter } from './adapters';
import { politeFetchText } from './utils/polite-fetch';
import { classifySourcePay, type SourcePayPresence } from '../src/lib/salary/sourcePay';
import type { SourceConfig, SourceType } from './types';

interface Args {
  per: number;
  budgetSec: number;
  types: string[] | null;
  json: boolean;
}

function parseArgs(argv: string[]): Args {
  const out: Args = { per: 8, budgetSec: 150, types: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--per') out.per = Number(argv[++i]);
    else if (a === '--budget') out.budgetSec = Number(argv[++i]);
    else if (a === '--types') out.types = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--json') out.json = true;
  }
  return out;
}

/**
 * List endpoints, mirroring each adapter's own fetch. Only JSON adapters are listed: for anything
 * else the raw payload is XML/RSS/HTML and the audit reports it as unverified rather than silent.
 */
const LIST_URL: Record<string, (target: string) => string> = {
  greenhouse: (t) => `https://boards-api.greenhouse.io/v1/boards/${t}/jobs?content=true&pay_transparency=true`,
  ashby: (t) => `https://api.ashbyhq.com/posting-api/job-board/${t}?includeCompensation=true`,
  lever: (t) => `https://api.lever.co/v0/postings/${t}?mode=json`,
  recruitee: (t) => `https://${t}.recruitee.com/api/offers/`,
  workable: (t) => `https://apply.workable.com/api/v1/widget/accounts/${t}`,
  bamboohr: (t) => `https://${t}.bamboohr.com/careers/list`,
  breezy: (t) => `https://${t}.breezy.hr/json`,
  smartrecruiters: (t) => `https://api.smartrecruiters.com/v1/companies/${t}/postings`,
  manatal: (t) => `https://api.manatal.com/open/v3/career-page/${t}/jobs/?page_size=50`,
  rippling: (t) => `https://ats.rippling.com/api/v2/board/${encodeURIComponent(t)}/jobs?page=0&pageSize=50`,
  pinpoint: (t) => `https://${t}.pinpointhq.com/postings.json`,
  teamtailor: (t) => `https://${t}.teamtailor.com/jobs.json`,
};

function extractItems(adapterType: string, body: string): unknown[] | null {
  const trimmed = body.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) return parsed;
  const obj = parsed as Record<string, unknown>;
  for (const key of ['jobs', 'content', 'offers', 'results', 'result', 'postings', 'data', 'items']) {
    const v = obj[key];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object' && Array.isArray((v as Record<string, unknown>).jobs)) {
      return (v as Record<string, unknown>).jobs as unknown[];
    }
  }
  return null;
}

interface BoardRow {
  type: string;
  target: string;
  rawItems: number | null;
  published: number;
  absent: number;
  uninspectable: number;
  adapterJobs: number;
  adapterWithSalary: number;
  error?: string;
}

interface AdapterTally {
  boards: number;
  measured: number;
  rawItems: number;
  published: number;
  absent: number;
  uninspectable: number;
  adapterJobs: number;
  adapterWithSalary: number;
  errors: number;
  fetchGaps: number;
}

function emptyTally(): AdapterTally {
  return { boards: 0, measured: 0, rawItems: 0, published: 0, absent: 0, uninspectable: 0, adapterJobs: 0, adapterWithSalary: 0, errors: 0, fetchGaps: 0 };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfgRaw = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'config/companies-scheduled.json'), 'utf-8'));
  const all: SourceConfig[] = Array.isArray(cfgRaw) ? cfgRaw : (cfgRaw.companies || []);
  const wanted = args.types ?? Object.keys(LIST_URL);
  const sample = wanted.flatMap((t) =>
    all.filter((c) => c.enabled && c.type === t).slice(0, args.per).map((c) => ({ ...c, type: t })),
  );

  const rows: BoardRow[] = [];
  const started = Date.now();
  let cursor = 0;

  const worker = async () => {
    while (true) {
      if (Date.now() - started > args.budgetSec * 1000) return;
      const k = cursor++;
      if (k >= sample.length) return;
      const board = sample[k];
      const row: BoardRow = {
        type: board.type,
        target: board.target,
        rawItems: null,
        published: 0,
        absent: 0,
        uninspectable: 0,
        adapterJobs: 0,
        adapterWithSalary: 0,
      };
      try {
        const adapter = getAdapter(board.type as SourceType);
        const urlFn = LIST_URL[board.type];
        const [body, jobs] = await Promise.all([
          urlFn ? politeFetchText(urlFn(board.target), { timeoutMs: 20000, retries: 0 } as never).catch((e: Error) => e) : Promise.resolve(null),
          adapter ? adapter.fetchJobs(board).catch((e: Error) => e) : Promise.resolve([]),
        ]);
        if (Array.isArray(jobs)) {
          row.adapterJobs = jobs.length;
          row.adapterWithSalary = jobs.filter((j) => (j.salary_min != null && j.salary_min > 0) || (j.salary_max != null && j.salary_max > 0)).length;
        } else {
          row.error = `adapter: ${(jobs as Error).message}`.slice(0, 120);
        }
        if (typeof body === 'string') {
          const items = extractItems(board.type, body);
          if (items) {
            row.rawItems = items.length;
            for (const item of items) {
              const presence: SourcePayPresence = classifySourcePay(item);
              if (presence === 'published') row.published++;
              else if (presence === 'absent') row.absent++;
              else row.uninspectable++;
            }
          }
        } else if (body instanceof Error) {
          row.error = (row.error ? row.error + '; ' : '') + `raw: ${body.message}`.slice(0, 120);
        }
      } catch (e) {
        row.error = String((e as Error)?.message || e).slice(0, 120);
      }
      rows.push(row);
      if (rows.length % 25 === 0) process.stderr.write(`  ...${rows.length}/${sample.length} boards\n`);
    }
  };

  await Promise.all(Array.from({ length: 8 }, worker));

  const tally: Record<string, AdapterTally> = {};
  for (const r of rows) {
    const t = (tally[r.type] ||= emptyTally());
    t.boards++;
    if (r.error) t.errors++;
    if (r.rawItems != null) {
      t.measured++;
      t.rawItems += r.rawItems;
      t.published += r.published;
      t.absent += r.absent;
      t.uninspectable += r.uninspectable;
    }
    t.adapterJobs += r.adapterJobs;
    t.adapterWithSalary += r.adapterWithSalary;
    if (r.rawItems != null && r.rawItems > 0 && r.adapterJobs === 0) t.fetchGaps++;
  }

  if (args.json) {
    console.log(JSON.stringify({ per: args.per, boards: rows.length, tally, rows }, null, 1));
    return;
  }

  const pct = (n: number, d: number) => (d > 0 ? ((n / d) * 100).toFixed(1) : '-');
  const lines: string[] = [];
  lines.push(`Salary coverage audit - ${rows.length} boards, up to ${args.per} per adapter, live`);
  lines.push('');
  lines.push('adapter        boards  items  published  silent  unverified  adapterJobs  withSalary  pub%   adapter%  verdict');
  for (const type of Object.keys(tally).sort()) {
    const t = tally[type];
    if (t.boards === 0) continue;
    const pubRate = pct(t.published, t.rawItems);
    const adapterRate = pct(t.adapterWithSalary, t.adapterJobs);
    let verdict = 'source mix';
    if (t.measured === 0) verdict = 'unmeasured (no JSON payload)';
    else if (t.published > t.adapterWithSalary) verdict = `parser gap (${t.published - t.adapterWithSalary} items)`;
    else if (t.fetchGaps > 0) verdict = `fetch problem (${t.fetchGaps} boards returned no jobs)`;
    lines.push(
      [
        type.padEnd(14),
        String(t.boards).padStart(6),
        String(t.rawItems).padStart(6),
        String(t.published).padStart(10),
        String(t.absent).padStart(7),
        String(t.uninspectable).padStart(10),
        String(t.adapterJobs).padStart(12),
        String(t.adapterWithSalary).padStart(11),
        `${pubRate}%`.padStart(6),
        `${adapterRate}%`.padStart(9),
        ` ${verdict}`,
      ].join(' '),
    );
  }
  const totalItems = Object.values(tally).reduce((a, t) => a + t.rawItems, 0);
  const totalPublished = Object.values(tally).reduce((a, t) => a + t.published, 0);
  const totalWithSalary = Object.values(tally).reduce((a, t) => a + t.adapterWithSalary, 0);
  lines.push('');
  lines.push(`overall: ${totalPublished} of ${totalItems} listed jobs carried a pay field (${pct(totalPublished, totalItems)}%), adapter produced salary on ${totalWithSalary}.`);
  lines.push('A published-but-unread count is a parser bug. Everything else is the source mix, and no extraction promise should be made from a single coverage percentage.');
  console.log(lines.join('\n'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
