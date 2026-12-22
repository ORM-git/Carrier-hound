/**
 * Second pass of the stored-skill repair: the heading and punctuation class (22 Dec 2026).
 *
 * The first pass (`scripts/repair-split-skill-items.ts`) wrote the 8 items a PDF line break had split, and left 21
 * items alone because they are a different class: a category label travelling into the item ("Languages: Java",
 * "Tools: Figma", "● Databases: SQL"), and a trailing full stop ("MongoDB.", "power."). The merged `cleanSkillItem`
 * strips both, so these are dead entries in a real profile for the same reason the splits were.
 *
 * Bounded three ways:
 * - the only change it can make is one `cleanSkillItem` makes on a stored item, and only in this class: a change that
 *   is whitespace alone (the split class) is SKIPPED and listed, never written here;
 * - an item the cleaner would drop entirely is left exactly as stored - this pass deletes nothing but duplicates;
 * - a stripped item that matches one already in the same profile is resolved the way main directed: keep the stripped
 *   item, drop the redundant original, and print both so the count change is visible in the diff.
 *
 * Dry run is the default. `--apply` writes.
 *
 *   npx tsx scripts/repair-heading-skill-items.ts            (prints what would change)
 *   npx tsx scripts/repair-heading-skill-items.ts --apply    (writes it)
 *
 * Needs SUPABASE_URL/NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/SUPABASE_SERVICE_KEY in the environment.
 */
import { createClient } from '@supabase/supabase-js';
import { cleanSkillItem } from '../src/lib/onboarding/resumeProfile';

const APPLY = process.argv.includes('--apply');

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || '';
if (!url || !key) {
  console.error('missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  process.exit(2);
}

/** The split class from the first pass: the two strings are equal once every space is removed. */
function isSplitRepair(before: string, after: string): boolean {
  const squash = (s: string) => s.replace(/\s+/g, '');
  return squash(before) === squash(after) && before !== after;
}

async function main() {
  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await supabase
    .from('onboarding_resume_profiles')
    .select('user_id, profile');
  if (error) {
    console.error(`read failed: ${error.message}`);
    process.exit(2);
  }

  const rows = (data ?? []).filter((r: any) => Array.isArray(r?.profile?.skills) && r.profile.skills.length > 0);
  const updates: Array<{ user_id: string; profile: any }> = [];
  const skipped: string[] = [];
  let changedItems = 0;
  let droppedDuplicates = 0;

  for (const row of rows as any[]) {
    const before: string[] = row.profile.skills.filter((s: unknown) => typeof s === 'string');
    const after: string[] = [];
    const seen = new Map<string, string>();
    let rowChanged = false;

    for (const item of before) {
      const next = cleanSkillItem(item) ?? item;
      if (next !== item) {
        if (isSplitRepair(item, next)) {
          // The first pass's class. It has already been written; anything left here is left alone and reported.
          skipped.push(`${row.user_id}: "${item}" -> "${next}"`);
          after.push(item);
          continue;
        }
        const kept = seen.get(next.toLowerCase());
        if (kept !== undefined) {
          droppedDuplicates += 1;
          rowChanged = true;
          console.log(`  ${row.user_id}  drop duplicate  "${item}"  (kept "${kept}")`);
          continue;
        }
        changedItems += 1;
        rowChanged = true;
        seen.set(next.toLowerCase(), next);
        console.log(`  ${row.user_id}  "${item}"  ->  "${next}"`);
        after.push(next);
        continue;
      }
      // Unchanged. A stored item that collides with a stripped one already emitted is the redundant original.
      const kept = seen.get(item.toLowerCase());
      if (kept !== undefined) {
        droppedDuplicates += 1;
        rowChanged = true;
        console.log(`  ${row.user_id}  drop duplicate  "${item}"  (kept "${kept}")`);
        continue;
      }
      seen.set(item.toLowerCase(), item);
      after.push(item);
    }

    if (rowChanged) updates.push({ user_id: row.user_id, profile: { ...row.profile, skills: after } });
  }

  console.log(`\nprofiles with skills: ${rows.length}`);
  console.log(`items rewritten:      ${changedItems}`);
  console.log(`duplicates dropped:   ${droppedDuplicates}`);
  console.log(`rows to update:       ${updates.length}`);
  if (skipped.length > 0) {
    console.log(`\nskipped, left exactly as stored (${skipped.length}) - the split class, not this pass:`);
    for (const line of skipped) console.log(`  ${line}`);
  }
  if (!APPLY) {
    console.log('\nDRY RUN: nothing written. Re-run with --apply.');
    return;
  }
  if (updates.length === 0) {
    console.log('\nnothing to write.');
    return;
  }
  for (const u of updates) {
    const { error: writeError } = await supabase
      .from('onboarding_resume_profiles')
      .update({ profile: u.profile })
      .eq('user_id', u.user_id);
    if (writeError) {
      console.error(`write failed for ${u.user_id}: ${writeError.message}`);
      process.exit(2);
    }
  }
  console.log(`\nAPPLIED: ${updates.length} row(s) updated.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
