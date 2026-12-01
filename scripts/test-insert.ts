import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import * as path from 'path';
import { randomUUID } from 'crypto';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });

async function check() {
  if (process.env.TEST_DB !== '1') {
    console.log('[SKIPPED] scripts/test-insert.ts: Set TEST_DB=1 to run throwaway upsert check against a test database. Skipping to protect production data.');
    process.exit(0);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceKey) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, serviceKey);
  // jobs.id is uuid; the marker lives in source_job_id.
  const testId = randomUUID();
  const marker = `__test_insert_marker_${Date.now()}`;
  const testApplyUrl = `https://example.invalid/test-insert/${marker}`;

  try {
    const { error: insertErr } = await supabase.from('jobs').insert([
      {
        id: testId,
        source: 'test_marker',
        source_job_id: marker,
        title: 'Throwaway Insert Test',
        company: 'Test Marker Corp',
        location: 'Remote',
        apply_url: testApplyUrl,
        is_active: false,
        status: 'expired',
      },
    ]);

    if (insertErr) {
      throw new Error(`Initial throwaway insert failed: ${insertErr.message}`);
    }

    const { error: upsertErr } = await supabase.from('jobs').upsert(
      [
        {
          id: testId,
          source: 'test_marker',
          source_job_id: marker,
          title: 'Updated Throwaway Title Test',
          company: 'Test Marker Corp',
          location: 'Remote',
          apply_url: testApplyUrl,
          is_active: false,
          status: 'expired',
        },
      ],
      // Same arbiter as scripts/ingest.ts. apply_url has only a partial unique index, which PostgREST cannot infer.
      { onConflict: 'source,source_job_id' }
    );

    console.log('Upsert on source,source_job_id result:', { error: upsertErr?.message, code: upsertErr?.code });
    if (upsertErr) {
      process.exit(1);
    }

    const { data: rows, error: readErr } = await supabase.from('jobs').select('title').eq('id', testId);
    if (readErr || rows?.length !== 1 || rows[0].title !== 'Updated Throwaway Title Test') {
      throw new Error(`Upsert did not update the row in place: ${readErr?.message ?? JSON.stringify(rows)}`);
    }
    console.log('Upsert updated the existing row in place.');
  } finally {
    await supabase.from('jobs').delete().eq('id', testId);
    console.log('Cleaned up throwaway test row:', testId);
  }
}

check().catch((err) => {
  console.error(err);
  process.exit(1);
});
