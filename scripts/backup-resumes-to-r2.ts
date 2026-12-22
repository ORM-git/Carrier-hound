/**
 * CareerMonke - nightly resume backup to Cloudflare R2.
 *
 * Usage:
 *   npx tsx scripts/backup-resumes-to-r2.ts                              # copy new and changed resumes
 *   npx tsx scripts/backup-resumes-to-r2.ts --dry                        # counts only, writes nothing
 *   npx tsx scripts/backup-resumes-to-r2.ts --restore --dry              # how many files a restore would put back
 *   npx tsx scripts/backup-resumes-to-r2.ts --restore --prefix=<userId>/ # put back one user's missing files
 *
 * Restore only adds files that are missing from Supabase. It never overwrites a live one.
 * Logic and safety rules: scripts/lib/resume-backup.ts. Setup and recovery steps: docs/disaster-recovery.md.
 */

import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

import { createClient } from "@supabase/supabase-js";
import { RESUME_BUCKET } from "../src/lib/onboarding/step2Resume";
import { startCronHeartbeat } from "./lib/cron-heartbeat";
import { reportCronFailure } from "./lib/cron-sentry";
import { r2BackupStore, runBackup, runRestore, supabaseResumeSource } from "./lib/resume-backup";

const CRON_NAME = "resume-backup";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dry = args.includes("--dry");
  const restore = args.includes("--restore");
  const prefix = args.find((a) => a.startsWith("--prefix="))?.slice("--prefix=".length) ?? "";

  const r2 = {
    endpoint: process.env.R2_ENDPOINT?.trim() ?? "",
    bucket: process.env.R2_BACKUP_BUCKET?.trim() ?? "",
    accessKeyId: process.env.R2_BACKUP_ACCESS_KEY_ID?.trim() ?? "",
    secretAccessKey: process.env.R2_BACKUP_SECRET_ACCESS_KEY?.trim() ?? "",
  };
  const set = Object.values(r2).filter(Boolean).length;
  if (set === 0) {
    // Lets this ship before the bucket exists. The warning shows on the run page until the secrets are added.
    console.log("::warning::Resume backup is NOT running: the R2 secrets are not set. See docs/disaster-recovery.md.");
    return;
  }
  if (set < 4) {
    throw new Error("Set all of R2_ENDPOINT, R2_BACKUP_BUCKET, R2_BACKUP_ACCESS_KEY_ID and R2_BACKUP_SECRET_ACCESS_KEY.");
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  }
  const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const source = supabaseResumeSource(supabase.storage.from(RESUME_BUCKET));
  const store = r2BackupStore(r2);

  if (restore) {
    const { restored } = await runRestore(source, store, { dry, prefix });
    console.log(`${dry ? "Would restore" : "Restored"} ${restored} resume(s).`);
    return;
  }

  const heartbeat = startCronHeartbeat(CRON_NAME);
  try {
    const r = await runBackup(source, store, { dry });
    console.log(
      `${dry ? "DRY RUN. " : ""}In Supabase: ${r.sourceFiles}. ${dry ? "To copy" : "Copied"}: ${r.copied}. ` +
        `${dry ? "To remove" : "Removed"}: ${r.purged}. Deleted in Supabase, still kept: ${r.waitingToPurge}.`
    );
    await heartbeat.ok();
  } catch (err) {
    await heartbeat.error();
    throw err;
  }
}

main().catch(async (err) => {
  console.error(`Resume backup failed: ${err instanceof Error ? err.message : "unknown error"}`);
  await reportCronFailure(CRON_NAME, err);
  process.exit(1);
});
