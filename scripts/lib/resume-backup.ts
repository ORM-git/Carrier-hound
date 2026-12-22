/**
 * Nightly copy of the private `resumes` Storage bucket to a private Cloudflare R2 bucket.
 *
 * Supabase's daily database backup holds the Storage metadata, not the files, so a resume deleted by mistake cannot
 * be brought back from it. This module holds the logic; scripts/backup-resumes-to-r2.ts wires it to the real stores.
 *
 * Rules:
 *   1. The repository is public, so its Actions logs are too. Object paths contain user ids and file names: nothing
 *      here logs a path or puts one in an error message. Counts only.
 *   2. A file missing from Supabase stays in the backup for GRACE_DAYS, then it is removed, so a deleted account's
 *      resume does not live on in the backup.
 *   3. A bad listing must never empty the backup: an empty source, or an unusually large purge, stops the run.
 */

import { execFile } from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

/** Same length as the Supabase Pro daily-backup window (docs/rpo-rto-targets.md). */
export const GRACE_DAYS = 7;
/** A purge above both of these is treated as a listing fault, not as real deletions. */
export const MAX_PURGE_COUNT = 20;
export const MAX_PURGE_SHARE = 0.25;

export const FILE_PREFIX = "resumes/";
export const STATE_KEY = "_state/missing.json";

const LIST_PAGE_SIZE = 100;
const DAY_MS = 86_400_000;

export interface StoredFile {
  path: string;
  size: number;
  modifiedAt: number;
}

export interface ResumeSource {
  list(): Promise<StoredFile[]>;
  download(filePath: string): Promise<Buffer>;
  /** Must refuse to overwrite an existing file. */
  upload(filePath: string, body: Buffer): Promise<void>;
}

export interface BackupStore {
  /** Every key in the backup bucket, including the state object. */
  list(): Promise<StoredFile[]>;
  get(key: string): Promise<Buffer>;
  put(key: string, body: Buffer): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Path to the ISO time a file was first seen missing from Supabase. */
export type MissingSince = Record<string, string>;

export interface BackupPlan {
  copy: string[];
  purge: string[];
  missingSince: MissingSince;
}

export interface BackupResult {
  sourceFiles: number;
  copied: number;
  purged: number;
  waitingToPurge: number;
}

export function planBackup(source: StoredFile[], backup: StoredFile[], previous: MissingSince, now: number): BackupPlan {
  if (source.length === 0 && backup.length > 0) {
    throw new Error(`Supabase listed 0 resumes but the backup holds ${backup.length}. Nothing was changed.`);
  }

  const backupByPath = new Map(backup.map((f) => [f.path, f]));
  const sourcePaths = new Set(source.map((f) => f.path));

  const copy = source
    .filter((f) => {
      const saved = backupByPath.get(f.path);
      return !saved || saved.size !== f.size || saved.modifiedAt < f.modifiedAt;
    })
    .map((f) => f.path);

  const missingSince: MissingSince = {};
  const purge: string[] = [];
  for (const f of backup) {
    if (sourcePaths.has(f.path)) continue;
    const since = previous[f.path] ?? new Date(now).toISOString();
    missingSince[f.path] = since;
    if (now - Date.parse(since) >= GRACE_DAYS * DAY_MS) purge.push(f.path);
  }

  if (purge.length > MAX_PURGE_COUNT && purge.length > backup.length * MAX_PURGE_SHARE) {
    throw new Error(`${purge.length} of ${backup.length} backed-up resumes are due for removal, above the safety limit. Nothing was changed.`);
  }
  return { copy, purge, missingSince };
}

function backedUpFiles(objects: StoredFile[]): StoredFile[] {
  return objects
    .filter((o) => o.path.startsWith(FILE_PREFIX))
    .map((o) => ({ ...o, path: o.path.slice(FILE_PREFIX.length) }));
}

export async function runBackup(
  source: ResumeSource,
  store: BackupStore,
  opts: { dry: boolean; now?: number }
): Promise<BackupResult> {
  const now = opts.now ?? Date.now();
  const [sourceFiles, objects] = await Promise.all([source.list(), store.list()]);
  const previous: MissingSince = objects.some((o) => o.path === STATE_KEY)
    ? JSON.parse((await store.get(STATE_KEY)).toString("utf8"))
    : {};
  const plan = planBackup(sourceFiles, backedUpFiles(objects), previous, now);
  const result: BackupResult = {
    sourceFiles: sourceFiles.length,
    copied: plan.copy.length,
    purged: plan.purge.length,
    waitingToPurge: Object.keys(plan.missingSince).length - plan.purge.length,
  };
  if (opts.dry) return result;

  for (const p of plan.copy) await store.put(FILE_PREFIX + p, await source.download(p));

  // Read the backup back before anything is removed: a copy that did not land must fail the run.
  const saved = new Map(backedUpFiles(await store.list()).map((f) => [f.path, f.size]));
  const wrong = sourceFiles.filter((f) => saved.get(f.path) !== f.size).length;
  if (wrong > 0) throw new Error(`${wrong} of ${sourceFiles.length} resumes are missing or have the wrong size in the backup.`);

  for (const p of plan.purge) {
    await store.remove(FILE_PREFIX + p);
    delete plan.missingSince[p];
  }
  await store.put(STATE_KEY, Buffer.from(JSON.stringify(plan.missingSince)));
  return result;
}

/** Puts back files that are in the backup and missing from Supabase. Never overwrites a live file. */
export async function runRestore(
  source: ResumeSource,
  store: BackupStore,
  opts: { dry: boolean; prefix: string }
): Promise<{ restored: number }> {
  const [sourceFiles, objects] = await Promise.all([source.list(), store.list()]);
  const live = new Set(sourceFiles.map((f) => f.path));
  const missing = backedUpFiles(objects).filter((f) => f.path.startsWith(opts.prefix) && !live.has(f.path));
  if (!opts.dry) {
    for (const f of missing) await source.upload(f.path, await store.get(FILE_PREFIX + f.path));
  }
  return { restored: missing.length };
}

const RESUME_CONTENT_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".txt": "text/plain",
  ".md": "text/markdown",
};

/** `bucket` is `supabase.storage.from("resumes")` made with the service role. */
export function supabaseResumeSource(bucket: any): ResumeSource {
  return {
    async list() {
      const files: StoredFile[] = [];
      const folders = [""];
      while (folders.length > 0) {
        const folder = folders.shift()!;
        for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
          const { data, error } = await bucket.list(folder, {
            limit: LIST_PAGE_SIZE,
            offset,
            sortBy: { column: "name", order: "asc" },
          });
          if (error || !Array.isArray(data)) throw new Error("Supabase Storage could not list the resumes bucket.");
          for (const item of data) {
            const itemPath = folder ? `${folder}/${item.name}` : item.name;
            if (item.id === null) {
              folders.push(itemPath);
            } else if (item.name !== ".emptyFolderPlaceholder") {
              files.push({ path: itemPath, size: Number(item.metadata?.size), modifiedAt: Date.parse(item.updated_at) });
            }
          }
          if (data.length < LIST_PAGE_SIZE) break;
        }
      }
      return files;
    },
    async download(filePath) {
      const { data, error } = await bucket.download(filePath);
      if (error || !data) throw new Error("Supabase Storage could not download a resume.");
      return Buffer.from(await data.arrayBuffer());
    },
    async upload(filePath, body) {
      const contentType = RESUME_CONTENT_TYPES[path.extname(filePath).toLowerCase()];
      const { error } = await bucket.upload(filePath, body, { upsert: false, contentType });
      if (error) throw new Error("Supabase Storage could not restore a resume.");
    },
  };
}

export interface R2Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** R2 through the AWS CLI, which GitHub's Ubuntu runners already have, so no package is added to the app. */
export function r2BackupStore(config: R2Config, awsBinary = "aws"): BackupStore {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AWS_ACCESS_KEY_ID: config.accessKeyId,
    AWS_SECRET_ACCESS_KEY: config.secretAccessKey,
    AWS_DEFAULT_REGION: "auto",
    // Newer CLI versions add checksum headers that not every S3-compatible store accepts.
    AWS_REQUEST_CHECKSUM_CALCULATION: "when_required",
    AWS_RESPONSE_CHECKSUM_VALIDATION: "when_required",
  };

  const s3api = (operation: string, args: string[]): Promise<string> =>
    new Promise((resolve, reject) => {
      execFile(
        awsBinary,
        ["s3api", operation, "--endpoint-url", config.endpoint, "--bucket", config.bucket, "--output", "json", ...args],
        { env, maxBuffer: 256 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (!err) return resolve(stdout);
          // stderr and err.message can hold the object key. Only the error code is safe for a public log.
          const code = /\(([A-Za-z0-9]+)\) when calling/.exec(stderr)?.[1] ?? "unknown error";
          reject(new Error(`R2 ${operation} failed: ${code}`));
        }
      );
    });

  const withTempFile = async <T>(run: (file: string) => Promise<T>): Promise<T> => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "resume-backup-"));
    try {
      return await run(path.join(dir, "object"));
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  };

  return {
    async list() {
      const out = await s3api("list-objects-v2", []);
      const contents = (out.trim() ? JSON.parse(out).Contents : null) ?? [];
      return contents.map((o: any) => ({ path: o.Key, size: o.Size, modifiedAt: Date.parse(o.LastModified) }));
    },
    get: (key) =>
      withTempFile(async (file) => {
        await s3api("get-object", ["--key", key, file]);
        return fs.readFile(file);
      }),
    put: (key, body) =>
      withTempFile(async (file) => {
        await fs.writeFile(file, body);
        await s3api("put-object", ["--key", key, "--body", file]);
      }),
    async remove(key) {
      await s3api("delete-object", ["--key", key]);
    },
  };
}
