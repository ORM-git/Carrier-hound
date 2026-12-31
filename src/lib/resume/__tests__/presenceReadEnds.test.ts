// Row 504: the read had no end. A hang left the jobs page on "loading", so a reader with no resume was never shown their
// own state until a reload.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchOnboardingResumePresence } from "../presence";

type Answer = () => Promise<unknown>;
const HANG: Answer = () => new Promise(() => {});
const NONE: Answer = async () => ({ data: null, error: null });
const DOWN: Answer = async () => ({ data: null, error: { message: "statement timeout" } });

/** One entry for each read of the upload row, in order. The last one repeats. */
function client(uploads: Answer[]) {
  let reads = 0;
  return {
    reads: () => reads,
    from: (table: string) => ({ select: () => ({ eq: () => ({ maybeSingle: () => {
      if (table !== "onboarding_resume_uploads") return NONE();
      return uploads[Math.min(reads++, uploads.length - 1)]();
    } }) }) }),
  };
}
async function read(uploads: Answer[], onReadFailed?: () => void, ms = 60_000) {
  const db = client(uploads);
  let answer: unknown = "no answer";
  void fetchOnboardingResumePresence("u-1", db, onReadFailed).then((a) => { answer = a; });
  await vi.advanceTimersByTimeAsync(ms);
  return { answer, reads: db.reads() };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("the onboarding resume read ends", () => {
  it("a read that hangs is asked once more, and the second answer counts", async () => {
    const failed = vi.fn();
    const { answer, reads } = await read([HANG, async () => ({ data: { storage_path: "u-1/r.pdf" }, error: null })], failed);
    expect(answer).toMatchObject({ hasUpload: true, storagePath: "u-1/r.pdf" });
    expect(reads).toBe(2);
    expect(failed).not.toHaveBeenCalled();
  });

  it("two reads that hang are a read that failed, said once, and not 'no resume'", async () => {
    const failed = vi.fn();
    const { answer, reads } = await read([HANG], failed);
    expect(answer).toMatchObject({ hasUpload: false });
    expect(reads).toBe(2);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("a read that answers, also with an error, is not asked again", async () => {
    const failed = vi.fn();
    expect((await read([NONE], failed, 0)).reads).toBe(1);
    expect(failed).not.toHaveBeenCalled();
    expect((await read([DOWN], failed, 0)).reads).toBe(1);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("a caller that cannot say 'could not read' is never told 'no resume' because of the clock", async () => {
    expect(await read([HANG])).toEqual({ answer: "no answer", reads: 1 });
  });
});
