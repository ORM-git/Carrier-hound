/**
 * scripts/measure-description-lengths.ts
 *
 * What do real postings look like before the storage cap cuts them?
 *
 * The stored corpus cannot answer this: 48.6% of rows sit exactly at the cap, so the cap is the p95.
 * This runs the real adapters - the same code ingest runs - against the boards we actually ingest,
 * and prints the length distribution of the body each one would store.
 *
 * It exists to answer one question: is DESCRIPTION_STORE_CHARS (src/lib/ingest/../utils/sanitizer.ts)
 * above every posting we really see, or is there a tail above it that the quote gate will keep failing.
 *
 * Usage:
 *   npx tsx scripts/measure-description-lengths.ts --type oracle --target <slug> [--target <slug> ...]
 *   npx tsx scripts/measure-description-lengths.ts --type bamboohr --target <slug> ...
 *
 * Prints count, p50, p90, p95, p99, max, and the share above 4,000 / 10,000 / 16,000 / 20,000.
 * Read-only: it fetches and measures, and writes nothing anywhere.
 */
import { getAdapter } from './adapters/index';
import type { SourceType } from './types';

const args = process.argv.slice(2);
const typeArg = args.indexOf('--type');
const TYPE = typeArg >= 0 ? (args[typeArg + 1] as SourceType) : null;
const TARGETS = args.reduce<string[]>((acc, a, i) => (a === '--target' && args[i + 1] ? [...acc, args[i + 1]] : acc), []);

/** Strip the way the adapters store: tags out, entities decoded, whitespace collapsed. */
function toText(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

async function main() {
  if (!TYPE || TARGETS.length === 0) {
    console.error('usage: --type <source type> --target <slug> [--target <slug> ...]');
    process.exit(2);
  }
  const adapter = getAdapter(TYPE);
  if (!adapter) {
    console.error(`no adapter registered for type "${TYPE}"`);
    process.exit(2);
  }
  const lens: number[] = [];
  for (const target of TARGETS) {
    const source = { id: `${TYPE}:${target}`, name: target, type: TYPE, target, enabled: true };
    try {
      const jobs = await adapter.fetchJobs(source as any, { timeoutMs: 60_000 });
      const sizes = jobs.map((j) => toText(j.description).length).filter((n) => n > 100);
      lens.push(...sizes);
      console.log(`${target}: ${jobs.length} postings, ${sizes.length} with a body`);
    } catch (err) {
      console.error(`${target}: fetch failed - ${(err as Error).message}`);
    }
  }
  if (!lens.length) {
    console.error('no bodies measured');
    process.exit(1);
  }
  lens.sort((a, b) => a - b);
  const share = (t: number) => `${((lens.filter((n) => n > t).length / lens.length) * 100).toFixed(1)}%`;
  console.log(JSON.stringify({
    postings: lens.length,
    p50: pct(lens, 0.5), p90: pct(lens, 0.9), p95: pct(lens, 0.95), p99: pct(lens, 0.99),
    max: lens[lens.length - 1],
    over4k: share(4000), over10k: share(10000), over16k: share(16000), over20k: share(20000),
  }, null, 1));
}

main().catch((err) => { console.error(err); process.exit(1); });
