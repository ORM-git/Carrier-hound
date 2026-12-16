/**
 * src/lib/onboarding/step2Resume.ts
 *
 * Edge-safe helpers for the onboarding resume upload (validation and storage; parsing lives in resumeParse.ts).
 * No Node Buffer / fs: Web streams and Uint8Array only, so it runs on Cloudflare Pages.
 */

export const RESUME_BUCKET = "resumes";
export const MAX_RESUME_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
// Multipart framing (boundaries, part headers, filename) on top of the file itself.
export const MAX_MULTIPART_OVERHEAD_BYTES = 64 * 1024;

export const RESUME_MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
} as const;
export type ResumeKind = keyof typeof RESUME_MIME;

export class BodyTooLargeError extends Error {}

/**
 * Reads a request body but stops (and cancels the stream) as soon as it exceeds maxBytes,
 * so an oversized upload is rejected before it is fully buffered. Rejects early on a
 * Content-Length that is already over the cap.
 */
export async function readBodyWithLimit(req: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new BodyTooLargeError();
  }
  if (!req.body) return new Uint8Array(0);

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLargeError();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function startsWith(bytes: Uint8Array, sig: number[]): boolean {
  return bytes.length >= sig.length && sig.every((b, i) => bytes[i] === b);
}

// ZIP limits for DOCX. A resume DOCX has tens of entries; these caps only stop archive bombs and parser abuse.
export const MAX_DOCX_ENTRIES = 1000;
export const MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
export const MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_COMMENT = 0xffff;

function u16(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8);
}
function u32(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
}

interface ZipDirectory {
  entries: { name: string; method: number; flags: number; compSize: number; size: number; localOffset: number }[];
  /** Bytes between the start of the file and the first local header (0 for a plain archive). */
  eocdOffset: number;
  cdOffset: number;
  cdSize: number;
}

/**
 * Reads the ZIP end-of-central-directory record and walks the central directory. Returns null unless the directory is
 * complete and self-consistent: single disk, no ZIP64, every header signature right, every name and offset inside the
 * file, and the directory ending exactly at the EOCD record. Never inflates anything.
 */
function readZipDirectory(bytes: Uint8Array): ZipDirectory | null {
  if (bytes.length < 22) return null;
  const lowest = Math.max(0, bytes.length - 22 - MAX_ZIP_COMMENT);
  for (let eocd = bytes.length - 22; eocd >= lowest; eocd--) {
    if (u32(bytes, eocd) !== 0x06054b50) continue;
    // The record's own comment must run exactly to the end of the file, else this is a stray signature.
    if (eocd + 22 + u16(bytes, eocd + 20) !== bytes.length) continue;
    const diskNo = u16(bytes, eocd + 4);
    const cdDisk = u16(bytes, eocd + 6);
    const onDisk = u16(bytes, eocd + 8);
    const total = u16(bytes, eocd + 10);
    const cdSize = u32(bytes, eocd + 12);
    const cdOffset = u32(bytes, eocd + 16);
    if (diskNo !== 0 || cdDisk !== 0 || onDisk !== total) return null;
    if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return null; // ZIP64 is not a resume
    if (total === 0 || total > MAX_DOCX_ENTRIES) return null;
    if (cdOffset + cdSize !== eocd) return null; // gap or data between the directory and its end record
    const entries: ZipDirectory["entries"] = [];
    let p = cdOffset;
    for (let e = 0; e < total; e++) {
      if (p + 46 > eocd || u32(bytes, p) !== 0x02014b50) return null;
      const nameLen = u16(bytes, p + 28);
      const next = p + 46 + nameLen + u16(bytes, p + 30) + u16(bytes, p + 32);
      if (next > eocd) return null;
      let name = "";
      for (let i = 0; i < nameLen; i++) name += String.fromCharCode(bytes[p + 46 + i]);
      entries.push({ name, flags: u16(bytes, p + 8), method: u16(bytes, p + 10), compSize: u32(bytes, p + 20), size: u32(bytes, p + 24), localOffset: u32(bytes, p + 42) });
      p = next;
    }
    if (p !== eocd) return null; // directory has bytes the entry count does not account for
    return { entries, eocdOffset: eocd, cdOffset, cdSize };
  }
  return null;
}

/**
 * A DOCX is a ZIP that starts at byte 0 with a local file header, has a complete central directory ending the file,
 * lists word/document.xml (stored or deflated, not encrypted) whose local header is where the directory says, and stays
 * under the entry and declared-size caps. A bare "PK" header, or "word/document.xml" appearing only as text, fails.
 */
export function isValidDocxZip(bytes: Uint8Array): boolean {
  if (!startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return false;
  const dir = readZipDirectory(bytes);
  if (!dir) return false;
  let totalSize = 0;
  let sawDocument = false;
  for (const e of dir.entries) {
    if (e.size > MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES) return false;
    totalSize += e.size;
    if (totalSize > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES) return false;
    if (e.localOffset + 30 > dir.cdOffset || u32(bytes, e.localOffset) !== 0x04034b50) return false;
    if (e.name === "word/document.xml") {
      if ((e.flags & 1) !== 0 || (e.method !== 0 && e.method !== 8) || e.compSize === 0) return false;
      sawDocument = true;
    }
  }
  return sawDocument;
}

/**
 * Inflates every entry of an already structure-checked DOCX with a hard output cap and compares the real inflated size to
 * the size the directory declares. A header that claims 200 bytes but inflates to hundreds of MB (a zip bomb) fails here,
 * before any library (mammoth/jszip) inflates the whole archive. Stored entries must have compressed size == declared size.
 * Output is counted, never buffered, and the stream is cancelled the moment it passes the declared size or the per-entry cap.
 */
export async function verifyDocxInflation(bytes: Uint8Array): Promise<boolean> {
  if (!isValidDocxZip(bytes)) return false;
  const dir = readZipDirectory(bytes)!;
  let total = 0;
  for (const e of dir.entries) {
    if ((e.flags & 1) !== 0) return false; // encrypted entry: not a resume
    const lh = e.localOffset;
    const start = lh + 30 + u16(bytes, lh + 26) + u16(bytes, lh + 28);
    const end = start + e.compSize;
    if (end > dir.cdOffset) return false;
    const cap = Math.min(e.size, MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES);
    if (e.method === 0) {
      if (e.compSize !== e.size) return false;
      total += e.size;
    } else if (e.method === 8) {
      const actual = await inflatedLength(bytes.subarray(start, end), cap);
      if (actual !== e.size) return false; // over the declared size (cancelled early), under it, or invalid
      total += actual;
    } else {
      return false;
    }
    if (total > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES) return false;
  }
  return true;
}

/** Length of the raw-deflate output, or -1 if it exceeds `cap` (stream cancelled) or is invalid. */
async function inflatedLength(data: Uint8Array, cap: number): Promise<number> {
  try {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    const reader = ds.readable.getReader();
    writer.write(data as unknown as BufferSource).catch(() => {});
    writer.close().catch(() => {});
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return n;
      n += value.byteLength;
      if (n > cap) {
        await reader.cancel().catch(() => {});
        return -1;
      }
    }
  } catch {
    return -1;
  }
}

/**
 * True when the file ends in a ZIP end record whose central directory really sits just before it (a PDF/ZIP polyglot).
 * Looser than readZipDirectory on purpose: a ZIP appended to a PDF has shifted offsets, and unzip tools accept that.
 */
function endsWithZipDirectory(bytes: Uint8Array): boolean {
  const lowest = Math.max(0, bytes.length - 22 - MAX_ZIP_COMMENT);
  for (let eocd = bytes.length - 22; eocd >= lowest; eocd--) {
    if (u32(bytes, eocd) !== 0x06054b50 || eocd + 22 + u16(bytes, eocd + 20) !== bytes.length) continue;
    const cdStart = eocd - u32(bytes, eocd + 12);
    if (cdStart >= 0 && u32(bytes, cdStart) === 0x02014b50) return true;
  }
  return false;
}

/**
 * Real file type from the bytes: %PDF- for PDF (and no ZIP directory behind it); a structurally valid DOCX ZIP for DOCX.
 * A Windows executable (MZ) is never either, even with a ZIP appended.
 */
export function sniffResumeKind(bytes: Uint8Array): ResumeKind | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return endsWithZipDirectory(bytes) ? null : "pdf";
  if (isValidDocxZip(bytes)) return "docx";
  return null;
}

/** Names the browser or a script can hide an extension behind: NUL, other control characters, or bidi overrides. */
export function hasUnsafeFileNameChars(name: string): boolean {
  return /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name);
}

export interface ResumeValidation {
  ok: boolean;
  kind?: ResumeKind;
  error?: string;
}

/** Declared MIME, extension and magic bytes must all agree on PDF or DOCX; size 1 byte..5 MB. */
export function validateResumeFile(bytes: Uint8Array, declaredMime: string, fileName: string): ResumeValidation {
  if (hasUnsafeFileNameChars(fileName)) return { ok: false, error: "That file name isn't allowed." };
  if (bytes.byteLength === 0) return { ok: false, error: "The upload arrived without the file. Please try uploading it again." };
  if (bytes.byteLength > MAX_RESUME_SIZE_BYTES) return { ok: false, error: "Resume must be 5 MB or smaller." };

  const ext = fileName.toLowerCase().split(".").pop();
  const kindFromExt: ResumeKind | null = ext === "pdf" ? "pdf" : ext === "docx" ? "docx" : null;
  if (!kindFromExt) return { ok: false, error: "Please upload a PDF or DOCX file." };
  if (declaredMime !== RESUME_MIME[kindFromExt]) {
    return { ok: false, error: "Please upload a PDF or DOCX file." };
  }
  const sniffed = sniffResumeKind(bytes);
  if (sniffed !== kindFromExt) {
    return { ok: false, error: "That file's contents don't match a PDF or DOCX." };
  }
  return { ok: true, kind: sniffed };
}

/** Display-only name: strip any path, control chars and odd characters; cap at 120 chars. */
export function sanitizeResumeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() || "resume";
  const cleaned = base.replace(/[^\w.\- ()]/g, "_").replace(/\s+/g, " ").trim();
  return (cleaned || "resume").slice(0, 120);
}

/** Per-user private folder; random object name so user input never becomes a storage key. */
export function buildResumeStoragePath(userId: string, kind: ResumeKind): string {
  return `${userId}/onboarding/${crypto.randomUUID()}.${kind}`;
}
