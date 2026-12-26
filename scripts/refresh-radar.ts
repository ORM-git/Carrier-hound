/**
 * One radar aggregate build, one stored row. The bootstrap, and the way to refresh by hand after a deploy.
 *
 * The reader route no longer builds (owner, 26 Dec 2026): it serves the stored row and the ingest run writes it when a
 * wave closes. A deploy that ships before any wave has closed leaves the row cold, and a cold row answers 503
 * "warming up" - honest, but nobody should have to wait a wave to see the radar. Run this once after a deploy:
 *
 *   npx tsx scripts/refresh-radar.ts
 *
 * It prints what it stored and how old the row is afterwards, so the answer to "did the bootstrap work" is in the
 * output rather than in a page someone has to open.
 */
import * as dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

import { buildRadarPayload } from '../src/lib/jobs/radarAggregate';
import { readRadarCacheRow, writeRadarCacheRow, RADAR_ROW_FRESH_MS } from '../src/lib/cache/radarAggregateRow';

dotenv.config({ path: '.env.local' });
dotenv.config();

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. This script writes the stored row, so it needs the service role.');
    process.exit(1);
  }

  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const before = await readRadarCacheRow(supabase).catch(() => null);
  if (before) {
    console.log(`Stored row before: computed ${Math.round((Date.now() - before.computedAt) / 60000)} minute(s) ago.`);
  } else {
    console.log('Stored row before: none (the reader route is answering 503 warming up until this succeeds).');
  }

  const startedAt = Date.now();
  const payload = await buildRadarPayload(supabase);
  const builtMs = Date.now() - startedAt;
  const written = await writeRadarCacheRow(supabase, payload);
  const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');

  console.log(`Built in ${builtMs}ms: ${payload?.header?.totalActive ?? '?'} active rows, ${payload?.cities?.length ?? 0} city group(s), ${bytes} bytes.`);
  if (!written) {
    console.error('NOT stored: the payload is over the row cap or the write failed. The reader keeps the previous row.');
    process.exit(1);
  }

  const after = await readRadarCacheRow(supabase).catch(() => null);
  const ageMs = after ? Date.now() - after.computedAt : 0;
  console.log(`Stored. Row age now ${Math.round(ageMs / 1000)}s; it is served fresh for ${Math.round(RADAR_ROW_FRESH_MS / 60000)} minute(s), and after that the reader gets it marked X-Radar-Stale until the next ingest wave rewrites it.`);
}

main().catch((err) => {
  console.error('Radar refresh failed:', err?.message || err);
  process.exit(1);
});
