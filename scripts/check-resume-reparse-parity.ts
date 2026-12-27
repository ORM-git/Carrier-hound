/**
 * Read-path proof for the bracketed-skill repair: re-parse one real resume and compare it to what is stored.
 *
 * Why this exists. The write-path proof for normalizeSkillItems (src/lib/onboarding/resumeProfile.ts) is a hand-built
 * array: it shows what the parser does with the fragments, not what it does with the document those fragments came
 * from. The read path is the half that can only be answered by the real file - the PDF that wrapped "AWS (ECS, S3,
 * Lambda)" across two lines - so this script downloads that user's stored resume, extracts its text with the same
 * edge-safe extractor the upload route uses, parses it with the rules parser, and prints the stored array beside the
 * parsed one.
 *
 * What it proves when it passes: the stored skills for that user are exactly what the fixed parser produces from the
 * same document, so the repair reached a real resume and not only an in-memory array.
 *
 * Read-only: it downloads the file and prints. It never writes the profile.
 *
 * Usage:
 *   npx tsx scripts/check-resume-reparse-parity.ts                       # the 20 Dec profile (5371092c)
 *   npx tsx scripts/check-resume-reparse-parity.ts --user <uuid>
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 * Exit code 1 on any difference, so a CI step can gate on it.
 */
import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import { extractResumeText } from "../src/lib/onboarding/resumeText";
import { parseResumeProfileRules } from "../src/lib/onboarding/resumeProfile";
import { RESUME_BUCKET } from "../src/lib/onboarding/step2Resume";

dotenv.config({ path: ".env.local" });
dotenv.config();

/** The 20 Dec profile that carried "AWS (ECS, S3" and "Lambda)" beside a clean "AWS". */
const DEFAULT_USER = "5371092c-1ecf-441b-863e-5e286611d302";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const next = process.argv[i + 1];
  return i >= 0 && next && !next.startsWith("--") ? next : fallback;
}

async function main() {
  const userId = arg("user", DEFAULT_USER);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(1);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const { data: row, error } = await supabase
    .from("onboarding_resume_profiles")
    .select("user_id, source_storage_path, parse_status, parsed_at, profile")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    console.error(`Could not read the profile: ${error.message}`);
    process.exit(1);
  }
  if (!row) {
    console.error(`No profile row for ${userId}.`);
    process.exit(1);
  }
  const stored: string[] = Array.isArray((row.profile as any)?.skills) ? (row.profile as any).skills : [];
  console.log(`user            ${row.user_id}`);
  console.log(`parsed_at       ${row.parsed_at} (${row.parse_status})`);
  console.log(`stored path     ${row.source_storage_path}`);
  console.log(`stored skills   ${stored.length}`);

  if (!row.source_storage_path) {
    console.error("The row carries no source_storage_path, so there is no document to re-parse.");
    process.exit(1);
  }
  const { data: file, error: dlError } = await supabase.storage.from(RESUME_BUCKET).download(row.source_storage_path);
  if (dlError || !file) {
    console.error(`Could not download the resume: ${dlError?.message ?? "no data"}`);
    process.exit(1);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = /\.docx?$/i.test(row.source_storage_path) ? "docx" : "pdf";
  const extracted = await extractResumeText(bytes, kind);
  if (extracted.failure || !extracted.text.trim()) {
    console.error(`Text extraction failed (${extracted.failure ?? "empty"}), so there is nothing to compare.`);
    process.exit(1);
  }
  console.log(`document        ${kind}, ${extracted.text.length} characters of text`);

  const reparsed = parseResumeProfileRules(extracted.text);
  const parsedSkills = reparsed.skills;
  console.log(`re-parsed       ${parsedSkills.length} skills`);

  const onlyStored = stored.filter((s) => !parsedSkills.includes(s));
  const onlyParsed = parsedSkills.filter((s) => !stored.includes(s));
  const orderSame = JSON.stringify(stored) === JSON.stringify(parsedSkills);

  if (onlyStored.length === 0 && onlyParsed.length === 0) {
    console.log(`\nPARITY: the stored skills are exactly what the fixed parser produces from the same document${orderSame ? "" : " (same items, different order)"}.`);
    if (!orderSame) console.log(`  stored order and parsed order differ; compare item sets, not sequences.`);
    process.exit(0);
  }
  console.error(`\nMISMATCH between the stored array and a fresh parse of the same document:`);
  if (onlyStored.length) console.error(`  only in the stored array: ${JSON.stringify(onlyStored)}`);
  if (onlyParsed.length) console.error(`  only in a fresh parse:    ${JSON.stringify(onlyParsed)}`);
  console.error(`  stored:   ${JSON.stringify(stored)}`);
  console.error(`  re-parsed: ${JSON.stringify(parsedSkills)}`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
