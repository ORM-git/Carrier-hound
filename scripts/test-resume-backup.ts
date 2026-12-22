/**
 * Offline tests for the nightly resume backup (scripts/lib/resume-backup.ts). In-memory stores, no network.
 *
 * Run: npx tsx scripts/test-resume-backup.ts
 */
import {
  FILE_PREFIX,
  GRACE_DAYS,
  STATE_KEY,
  planBackup,
  r2BackupStore,
  runBackup,
  runRestore,
  supabaseResumeSource,
  type BackupStore,
  type ResumeSource,
  type StoredFile,
} from "./lib/resume-backup";

let passed = 0;
let failed = 0;
function check(cond: boolean, label: string): void {
  if (cond) { passed += 1; console.log(`PASS: ${label}`); }
  else { failed += 1; console.log(`FAIL: ${label}`); }
}

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-22T00:00:00Z");

function memory(clock: () => number) {
  const files = new Map<string, { body: Buffer; at: number }>();
  const list = async (): Promise<StoredFile[]> =>
    [...files].map(([p, f]) => ({ path: p, size: f.body.length, modifiedAt: f.at }));
  const get = async (p: string) => files.get(p)!.body;
  const put = async (p: string, body: Buffer) => void files.set(p, { body, at: clock() });
  const source: ResumeSource = { list, download: get, upload: put };
  const store: BackupStore = { list, get, put, remove: async (p) => void files.delete(p) };
  return { files, source, store, put };
}

async function throws(run: () => unknown): Promise<string | null> {
  try { await run(); return null; } catch (e) { return (e as Error).message; }
}

async function main(): Promise<void> {
  let now = T0;
  const live = memory(() => now);
  const r2 = memory(() => now);
  await live.put("u1/cv.pdf", Buffer.from("one"));
  await live.put("u2/cv.docx", Buffer.from("two"));
  const run = (dry = false) => runBackup(live.source, r2.store, { dry, now });

  check((await run(true)).copied === 2 && r2.files.size === 0, "dry run counts both files and writes nothing");
  now += 1000;
  check((await run()).copied === 2 && r2.files.get(`${FILE_PREFIX}u1/cv.pdf`)?.body.toString() === "one", "first run copies every file");
  check((await run()).copied === 0, "an unchanged file is not copied again");

  now += DAY;
  await live.put("u1/cv.pdf", Buffer.from("new"));
  now += 1000;
  check((await run()).copied === 1 && r2.files.get(`${FILE_PREFIX}u1/cv.pdf`)?.body.toString() === "new", "a replaced file with the same size is copied again");

  live.files.delete("u2/cv.docx");
  const deletedAt = now;
  check((await run()).waitingToPurge === 1 && r2.files.has(`${FILE_PREFIX}u2/cv.docx`), "a deleted file stays in the backup at first");
  now = deletedAt + GRACE_DAYS * DAY - 1;
  await run();
  check(r2.files.has(`${FILE_PREFIX}u2/cv.docx`), "it is still there just before the grace period ends");

  check((await runRestore(live.source, r2.store, { dry: true, prefix: "" })).restored === 1 && !live.files.has("u2/cv.docx"), "restore dry run changes nothing");
  check((await runRestore(live.source, r2.store, { dry: false, prefix: "u1/" })).restored === 0, "restore leaves live files and other users alone");
  check((await runRestore(live.source, r2.store, { dry: false, prefix: "u2/" })).restored === 1 && live.files.get("u2/cv.docx")?.body.toString() === "two", "restore puts the deleted file back");
  await run();
  check(r2.files.get(STATE_KEY)?.body.toString() === "{}", "a file that came back is no longer waiting for removal");

  live.files.delete("u2/cv.docx");
  await run();
  now += GRACE_DAYS * DAY;
  check((await run()).purged === 1 && !r2.files.has(`${FILE_PREFIX}u2/cv.docx`), "after the grace period it is removed");

  live.files.clear();
  const before = r2.files.size;
  check(/listed 0 resumes/.test((await throws(run)) ?? "") && r2.files.size === before, "an empty Supabase listing stops the run and removes nothing");

  const many = Array.from({ length: 100 }, (_, i) => ({ path: `u${i}/cv.pdf`, size: 1, modifiedAt: T0 }));
  const old = Object.fromEntries(many.map((f) => [f.path, new Date(T0).toISOString()]));
  const later = T0 + 30 * DAY;
  check((await throws(() => planBackup(many.slice(0, 60), many, old, later))) !== null, "removing 40 of 100 files is refused");
  check(planBackup(many.slice(0, 80), many, old, later).purge.length === 20, "removing 20 of 100 files is allowed");

  const lossy = memory(() => now);
  await live.put("u9/secret-name.pdf", Buffer.from("nine"));
  const lost = await throws(() => runBackup(live.source, { ...lossy.store, put: async () => {} }, { dry: false, now }));
  check(lost !== null && !lost.includes("secret-name"), "a copy that did not land fails the run, without naming the file");

  // Supabase Storage lists one folder at a time, 100 entries a page; a folder has a null id.
  const folders: Record<string, any[]> = { "": Array.from({ length: 150 }, (_, i) => ({ name: `u${i}`, id: null })) };
  for (let i = 0; i < 150; i++) {
    folders[`u${i}`] = [{ name: "cv.pdf", id: "x", updated_at: "2026-12-01T00:00:00Z", metadata: { size: 5 } }];
  }
  folders.u0.push({ name: "onboarding", id: null });
  folders["u0/onboarding"] = [{ name: "deep.pdf", id: "y", updated_at: "2026-12-01T00:00:00Z", metadata: { size: 7 } }];
  const bucket = { list: async (f: string, o: any) => ({ data: folders[f].slice(o.offset, o.offset + o.limit), error: null }) };
  const listed = await supabaseResumeSource(bucket).list();
  check(listed.length === 151 && listed.some((f) => f.path === "u0/onboarding/deep.pdf" && f.size === 7), "every page and nested folder is listed");
  const listError = await throws(() => supabaseResumeSource({ list: async () => ({ data: null, error: { message: "u1/cv.pdf" } }) }).list());
  check(listError !== null && !listError.includes("u1"), "a failed listing stops the run instead of looking empty");

  const cliError = await throws(() =>
    r2BackupStore({ endpoint: "http://127.0.0.1:1", bucket: "b", accessKeyId: "a", secretAccessKey: "s" }, "no-such-aws").remove("resumes/u1/cv.pdf")
  );
  check(cliError === "R2 delete-object failed: unknown error", "a CLI failure never prints the file path");

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void main();
