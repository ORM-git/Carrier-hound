// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  RESUME_EMPTY_ERROR,
  RESUME_UNREADABLE_ERROR,
  resolveResumePick,
} from "../resumePick";
import { MAX_RESUME_SIZE_BYTES } from "../step2Resume";

/** The input the resolver re-reads while it waits; only `files` is used. */
function fakeInput(initial: File[] = []) {
  const state = { files: initial };
  return {
    state,
    input: state as unknown as HTMLInputElement,
    set(files: File[]) {
      state.files = files;
    },
  };
}

const pdf = (name = "cv.pdf", body = "%PDF-1.4 FIXTURE") => new File([body], name, { type: "application/pdf" });

describe("resolveResumePick", () => {
  it("returns the picked File as-is when its bytes are already readable", async () => {
    const picked = pdf();
    const out = await resolveResumePick(picked, null, { waitMs: 50, pollMs: 10 });
    expect(out.status).toBe("ready");
    if (out.status !== "ready") return;
    expect(out.file).toBe(picked);
    expect(out.file.size).toBe(picked.size);
  });

  it("waits for a pick that arrives as an empty placeholder and is replaced a moment later", async () => {
    const placeholder = new File([], "late.pdf", { type: "application/pdf" });
    const real = pdf("late.pdf", "%PDF-1.4 THE REAL BYTES");
    const { input, set } = fakeInput([placeholder]);
    setTimeout(() => set([real]), 40);

    const out = await resolveResumePick(placeholder, input, { waitMs: 1000, pollMs: 10 });
    expect(out.status).toBe("ready");
    if (out.status !== "ready") return;
    expect(out.file.name).toBe("late.pdf");
    expect(await out.file.text()).toContain("THE REAL BYTES");
  });

  it("waits for a change event that arrived before the input held anything", async () => {
    const real = pdf("filled.pdf");
    const { input, set } = fakeInput([]);
    setTimeout(() => set([real]), 40);

    const out = await resolveResumePick(null, input, { waitMs: 1000, pollMs: 10 });
    expect(out.status).toBe("ready");
    if (out.status !== "ready") return;
    expect(out.file.size).toBe(real.size);
  });

  it("calls a file that stays empty empty, after waiting", async () => {
    const empty = new File([], "empty.pdf", { type: "application/pdf" });
    const { input } = fakeInput([empty]);
    const out = await resolveResumePick(empty, input, { waitMs: 60, pollMs: 10 });
    expect(out).toEqual({ status: "error", error: RESUME_EMPTY_ERROR });
  });

  it("does not call a file empty when it reports a size but yields no bytes", async () => {
    const unreadable = pdf("unreadable.pdf");
    Object.defineProperty(unreadable, "arrayBuffer", { value: async () => new ArrayBuffer(0) });
    const { input } = fakeInput([unreadable]);
    const out = await resolveResumePick(unreadable, input, { waitMs: 60, pollMs: 10 });
    expect(out).toEqual({ status: "error", error: RESUME_UNREADABLE_ERROR });
  });

  it("reports nothing picked when the picker never fills the input", async () => {
    const { input } = fakeInput([]);
    const out = await resolveResumePick(null, input, { waitMs: 40, pollMs: 10 });
    expect(out).toEqual({ status: "none" });
  });

  it("rejects the wrong type and an oversized file without waiting", async () => {
    const txt = new File(["hello"], "notes.txt", { type: "text/plain" });
    expect(await resolveResumePick(txt, null, { waitMs: 5000, pollMs: 10 })).toEqual({
      status: "error",
      error: "Please upload a PDF or DOCX file.",
    });

    const big = new File(["x"], "big.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: MAX_RESUME_SIZE_BYTES + 1 });
    expect(await resolveResumePick(big, null, { waitMs: 5000, pollMs: 10 })).toEqual({
      status: "error",
      error: "Resume must be 5 MB or smaller.",
    });
  });
});
