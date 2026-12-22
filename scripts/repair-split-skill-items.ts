/**
 * Repair the resume skill items the old extractor stored with a word split by a space (22 Dec 2026).
 *
 * The extractor fix merged as #3116 (`ab5844aa2`), but the items already stored were parsed before it, so they keep
 * the split: "Languag es: Python", "Scikit - learn", "Streamli t", "canvas - based scrubbers". They match nothing, so
 * they are dead entries in a real profile.
 *
 * This is a repair of our own stored strings, not a change of meaning, so it is bounded twice:
 * - it only rewrites items the merged `cleanSkillItem` changes;
 * - and it only rewrites a change that is a split being rejoined (whitespace removed, nothing else). Every other
 *   change the cleaner makes - stripping a "Tools: " heading, dropping a trailing full stop - is SKIPPED and the item
 *   is left exactly as stored, then listed so the second pass can be built from the list. This run cannot make a
 *   change outside the split class, whatever the stored data contains.
 *
 * Dry run is the default. `--apply` writes.
 *
 *   npx tsx scripts/repair-split-skill-items.ts            (prints what would change)
 *   npx tsx scripts/repair-split-skill-items.ts --apply    (writes it)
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

/**
 * A change this pass is allowed to make: whitespace removed and NOTHING else. Comparing the two strings with all
 * whitespace stripped makes the test exact - a spaced hyphen closing up ("Scikit - learn" -> "Scikit-learn"), a word
 * split by the PDF line break ("Streamli t" -> "Streamlit"), a space before a closing paren - all pass, and every other
 * repair the merged cleaner performs (stripping a "Tools: " heading, dropping a trailing full stop) fails and stops
 * the run. Those are the second pass, on main's instruction, not this one.
 */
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

  // The profile is one JSONB column (`profile`), keyed by user_id: skills live at profile.skills.
  const rows = (data ?? []).filter((r: any) => Array.isArray(r?.profile?.skills) && r.profile.skills.length > 0);
  let changedRows = 0;
  let changedItems = 0;
  const skipped: string[] = [];
  const collisions: string[] = [];
  const updates: Array<{ user_id: string; profile: any }> = [];

  for (const row of rows as any[]) {
    const before: string[] = row.profile.skills.filter((s: unknown) => typeof s === 'string');
    const after: string[] = [];
    for (const item of before) {
      const next = cleanSkillItem(item) ?? item;
      if (next === item) {
        after.push(item);
        continue;
      }
      // Outside the split class: this pass leaves the item exactly as stored and reports it instead. The item is not
      // dropped, not rewritten and not "fixed" a second way - the heading/punctuation class is its own apply.
      if (!isSplitRepair(item, next)) {
        skipped.push(`${row.user_id}: "${item}" -> "${next}"`);
        after.push(item);
        continue;
      }
      // No de-duplication here (22 Dec, main's call): this run writes exactly the split repair, so the diff is one
      // class and provable. A repaired item that collides with one already stored is left as a collision and reported,
      // not merged - the duplicate question is decided after this repair has landed.
      const already = before.some((other) => other !== item && other.toLowerCase() === next.toLowerCase());
      if (already) {
        collisions.push(`${row.user_id}: "${item}" -> "${next}" collides with an item already stored`);
        after.push(item);
        continue;
      }
      changedItems += 1;
      console.log(`  ${row.user_id}  "${item}"  ->  "${next}"`);
      after.push(next);
    }
    if (after.some((s, i) => s !== before[i])) {
      changedRows += 1;
      // Everything else in the profile is written back untouched: this pass owns `skills` and nothing else.
      updates.push({ user_id: row.user_id, profile: { ...row.profile, skills: after } });
    }
  }

  console.log(`\nprofiles with skills: ${rows.length}`);
  console.log(`items repaired:       ${changedItems}`);
  console.log(`rows to update:       ${changedRows}`);

  if (collisions.length > 0) {
    console.log(`\ncollisions left alone (${collisions.length}) - a repaired item that matches one already stored:`);
    for (const line of collisions) console.log(`  ${line}`);
  }
  if (skipped.length > 0) {
    console.log(`\nskipped, left exactly as stored (${skipped.length}) - a change outside the split class, for the second pass:`);
    for (const line of skipped) console.log(`  ${line}`);
  }
  if (!APPLY) {
    console.log('\nDRY RUN: nothing written. Re-run with --apply.');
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
