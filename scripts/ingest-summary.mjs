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
// Only the per-board table's own rows: the report keeps a Blocked, a Failed and a zero-rows table below it, and
// every one of those rows also starts with `|`. Reading to the end of the file counted those rows as boards - the
// "top N of M" total included them, and a blocked board's row could appear as if it had fetched jobs.
const tableRows = [];
for (let i = headerIdx + 2; i < lines.length; i++) {
  if (!lines[i].trim().startsWith('|')) break;
  tableRows.push(lines[i]);
}
const rows = tableRows.map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));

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

// A blocked board carries errors: 0, so it never reaches the table above, and the preamble states the count
// without naming one. A run page that says "blocked: 27" and cannot say which 27 sends the reader to an artifact
// that needs a token - which is the same silence the count was added to break. The report already has these
// sections; take them verbatim rather than re-deriving anything.
const sectionOf = (heading) => {
  const start = lines.findIndex((l) => l.trim().startsWith(heading));
  if (start === -1) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].trim().startsWith('## ')) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n').trimEnd();
};
// Every blocked heading the report can write, not just the first two: a run whose blocked boards are all
// inferred-and-persisting lands in the third table, and reading two of three is the same silence again.
const blockedSections = [
  sectionOf('## Blocked (bot challenge'),
  sectionOf('## Blocked long'),
  sectionOf('## Blocked, inferred and persisting'),
].filter(Boolean);

const out = [
  preamble,
  '',
  ...blockedSections.flatMap((section) => [section, '']),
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
