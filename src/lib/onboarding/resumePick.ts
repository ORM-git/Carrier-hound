/**
 * src/lib/onboarding/resumePick.ts
 *
 * Turns what a picker or a drop handed the page into the bytes we are actually going to upload.
 *
 * The File object a change event delivers is not guaranteed to be readable at the moment it arrives. A pick staged in
 * two steps hands over an empty placeholder first and the bytes a moment later, with no second change event, and a
 * picker that points at a file it has not downloaded yet (a cloud-provider entry on Android, an iCloud file that is
 * not local) behaves the same way. Deciding "empty" from that first synchronous read threw away a file the reader had
 * just chosen: the page said "That file is empty." about a file that was not, and the early return meant nothing was
 * ever uploaded. This module waits, for a bounded window, for the bytes to arrive, and keeps three outcomes apart:
 * ready to upload, nothing picked, or a file whose contents could not be read.
 *
 * Edge-safe: no Node APIs, no DOM beyond the input element it is handed.
 */

import { MAX_RESUME_SIZE_BYTES } from "./step2Resume";

/** How long a pick may take to become readable. Long enough for a staged hand-off, short enough to stay invisible. */
export const RESUME_BYTES_WAIT_MS = 1500;
export const RESUME_BYTES_POLL_MS = 100;

export const RESUME_EMPTY_ERROR = "That file is empty. If it is stored in the cloud, download it first and try again.";
// The file is not empty - we simply could not read its bytes. Saying "empty" here is what told a reader their own
// PDF was broken when the pick had not finished arriving.
export const RESUME_UNREADABLE_ERROR = "We couldn't read that file. Pick it again and it will upload.";

export type ResolvedResumePick =
  | { status: "ready"; file: File }
  | { status: "none" }
  | { status: "error"; error: string };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fileFromInput(input: HTMLInputElement | null): File | null {
  try {
    const files = input?.files;
    return files && files.length > 0 ? files[0] : null;
  } catch {
    return null;
  }
}

async function readBytes(file: File): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

function resumeKindOf(name: string): "pdf" | "docx" | null {
  const ext = name.toLowerCase().split(".").pop();
  return ext === "pdf" || ext === "docx" ? ext : null;
}

/**
 * The body to upload: the File we read when it is the one the reader picked, otherwise a File built from the bytes we
 * actually read. Uploading the picked object while its bytes are still arriving is what sends an empty part to the
 * server even though the page believed the size was fine.
 */
function uploadableFile(bytes: Uint8Array, candidate: File, picked: File | null): File {
  if (candidate === picked && bytes.byteLength === candidate.size) return candidate;
  try {
    // The bytes came from this File, so they are a valid BlobPart; the cast only satisfies TS's ArrayBufferLike check.
    return new File([bytes] as unknown as BlobPart[], candidate.name, { type: candidate.type });
  } catch {
    return candidate;
  }
}

/**
 * Resolves the picked file to bytes we can upload. `picked` may be null when a change event arrives before the picker
 * has filled the input; `input` is the control to re-read while waiting (null for a drop, where the File is complete).
 */
export async function resolveResumePick(
  picked: File | null,
  input: HTMLInputElement | null,
  options: { waitMs?: number; pollMs?: number } = {}
): Promise<ResolvedResumePick> {
  const waitMs = options.waitMs ?? RESUME_BYTES_WAIT_MS;
  const pollMs = options.pollMs ?? RESUME_BYTES_POLL_MS;
  const deadline = Date.now() + waitMs;
  let candidate = picked ?? fileFromInput(input);

  for (;;) {
    if (candidate) {
      if (!resumeKindOf(candidate.name)) return { status: "error", error: "Please upload a PDF or DOCX file." };
      if (candidate.size > MAX_RESUME_SIZE_BYTES) return { status: "error", error: "Resume must be 5 MB or smaller." };
      const bytes = await readBytes(candidate);
      if (bytes && bytes.byteLength > 0) {
        if (bytes.byteLength > MAX_RESUME_SIZE_BYTES) {
          return { status: "error", error: "Resume must be 5 MB or smaller." };
        }
        return { status: "ready", file: uploadableFile(bytes, candidate, picked) };
      }
    }
    if (Date.now() >= deadline) break;
    await sleep(pollMs);
    // The picker can replace its entry with the materialised file while we wait, with no second change event.
    const live = fileFromInput(input);
    if (live && live !== candidate && (live.size > 0 || !candidate)) candidate = live;
  }

  if (!candidate) return { status: "none" };
  if (candidate.size === 0) return { status: "error", error: RESUME_EMPTY_ERROR };
  return { status: "error", error: RESUME_UNREADABLE_ERROR };
}
