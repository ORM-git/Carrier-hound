#!/usr/bin/env node
/**
 * Publish a size-capped view of the ingest report into the GitHub step summary.
 *
 * The full per-board table rides the artifact (reports/ingest-report.md). An artifact needs a token to download,
 * so "did the new boards actually write" was unanswerable from outside the runner. The step summary is readable
 * through the API without one.
 *
 * This reads the report the run already wrote - it never re-derives a number - and prints: the preamble verbatim
 * (cycle, duration, coverage, job totals), every board that reported errors, and the boards that fetched the most.
 * The artifact remains the full list, and the summary says so.
 *
 * Usage: node scripts/ingest-summary.mjs reports/ingest-report.md >> "$GITHUB_STEP_SUMMARY"
 */
import fs from 'node:fs';

const MAX_TOP = 20;
// GitHub truncates a step summary past 1 MiB. Stay under it even when a run touches every board.
const MAX_BYTES = 900 * 1024;

const file = process.argv[2] ?? 'reports/ingest-report.md';

let md;
try {
  md = fs.readFileSync(file, 'utf8');
} catch {
  process.stdout.write(
    '## Ingest report\n\n' +
      `No report file was produced by this run (\`${file}\` is missing), so there is no per-board table to show. ` +
      'The ingest step log carries the reason.\n',
  );
  process.exit(0);
}

const lines = md.split('\n');
const headerIdx = lines.findIndex((l) => l.trim().startsWith('| source |'));
const preamble = (headerIdx === -1 ? lines : lines.slice(0, headerIdx)).join('\n').trimEnd();

if (headerIdx === -1) {
  process.stdout.write(`${preamble}\n\nThe report has no per-board table. Full file: \`${file}\`.\n`);
  process.exit(0);
}

const tableHeader = lines[headerIdx];
const tableRule = lines[headerIdx + 1];
const rows = lines
  .slice(headerIdx + 2)
  .filter((l) => l.trim().startsWith('|'))
  .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const boards = rows.map((cells) => ({
  cells,
  name: cells[0] ?? '',
  fetched: num(cells[2]),
  errors: num(cells[7]),
}));

const failed = boards.filter((b) => b.errors > 0);
const failedNames = new Set(failed.map((b) => b.name));
const top = boards
  .filter((b) => !failedNames.has(b.name))
  .sort((a, b) => b.fetched - a.fetched || a.name.localeCompare(b.name))
  .slice(0, MAX_TOP);

const table = (list) =>
  [tableHeader, tableRule, ...list.map((b) => `| ${b.cells.join(' | ')} |`)].join('\n');

const out = [
  preamble,
  '',
  `### Boards that reported errors (${failed.length})`,
  '',
  failed.length ? table(failed) : '_None. Every board this run touched reported zero errors._',
  '',
  `### Top ${top.length} boards by jobs fetched (of ${boards.length})`,
  '',
  top.length ? table(top) : '_No board returned rows._',
  '',
  `Full per-board table for all ${boards.length} boards: the \`ingest-report-shard-*\` artifact (\`reports/ingest-report.md\`). ` +
    'This summary is capped; the artifact is not.',
  '',
].join('\n');

let text = out;
if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
  const kept = [];
  let bytes = 0;
  for (const line of text.split('\n')) {
    bytes += Buffer.byteLength(`${line}\n`, 'utf8');
    if (bytes > MAX_BYTES - 400) break;
    kept.push(line);
  }
  text = `${kept.join('\n')}\n\n_Summary truncated at the runner's size limit; the artifact holds the full table._\n`;
}

process.stdout.write(text);
