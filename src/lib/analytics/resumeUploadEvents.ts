/**
 * The resume upload's three events (owner, 18 Dec: analytics spec item 2).
 *
 * A failure and a success are different questions, so they are different events rather than one event with a flag:
 * "how many people start an upload" cannot answer "how many files we could not read", and a single event with a
 * status would make both of them a filter away from being forgotten.
 *
 * One event per picked file. The key is name + lastModified + size - the same tuple MobileProfileSources keys its
 * render on - because that is what identifies "this file" across a change event, a drop and the effect that processes a
 * restored pick: the same File object arrives by all three routes, and a reader who picks the same file twice has not
 * started a second upload.
 */
import { phCapture } from "@/lib/analytics/posthog";

export type ResumeSurface = "onboarding" | "profile";

/**
 * The Set is per component on purpose: onboarding and the profile each hold their own, and a file picked in onboarding
 * and picked again in profile is TWO uploads, not one - someone who abandoned onboarding and retried in profile has
 * done it twice and the funnel should say so. Do not thread one Set across surfaces to "dedupe" that: the dedupe is
 * for the same pick arriving by several routes within one surface, and cross-surface dedupe is a capability nothing
 * should use.
 */
export function resumePickKey(file: { name: string; lastModified: number; size: number }): string {
  return `${file.name}\u0000${file.lastModified}\u0000${file.size}`;
}

/** True the first time this file is seen, false for a re-pick. Callers use the answer to decide whether to report the
 *  completion or the failure too: a cycle that never started must not finish. */
export function resumeUploadStarted(file: File, surface: ResumeSurface, seen: Set<string>): boolean {
  const key = resumePickKey(file);
  if (seen.has(key)) return false;
  seen.add(key);
  phCapture("resume_upload_started", {
    file_type: file.type || "",
    file_size_bytes: file.size,
    surface,
  });
  return true;
}

/** `parsedOk` is the parse result the upload call already returned - never a guess made here. */
export function resumeUploadCompleted(parsedOk: boolean, surface: ResumeSurface): void {
  phCapture("resume_upload_completed", { parsed_ok: parsedOk, surface });
}

/** `reason` is the message the reader is shown, so the event and the screen agree. */
export function resumeUploadFailed(reason: string, fileType: string, surface: ResumeSurface): void {
  phCapture("resume_upload_failed", { reason, surface, file_type: fileType });
}
