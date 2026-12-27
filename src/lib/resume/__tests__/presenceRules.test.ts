import { describe, expect, it } from "vitest";
import { presenceFromRows } from "@/lib/resume/presenceRules";

// Owner, 15 Dec: measured live, 11 of the 47 stored onboarding resume profiles were parse_status "failed", and those
// readers were waved past onboarding into a feed that cannot score them. The type already drew the right line -
// hasUpload means "a file is on record", usable means "it was read and belongs to the current file" - and the defect
// was that the gate read hasUpload and ignored usable. These tests pin the distinction so it cannot be collapsed
// again, and lib/auth/__tests__/onboardingCompletion.test.ts pins that the gate now asks for usable.

describe("a file on record and a resume that could be read are different facts", () => {
  it("counts a parsed profile that belongs to the current file", () => {
    const p = presenceFromRows({ storage_path: "u/a.pdf" }, true, {
      parse_status: "parsed",
      source_storage_path: "u/a.pdf",
    });
    expect(p.hasUpload).toBe(true);
    expect(p.usable).toBe(true);
    expect(p.storagePath).toBe("u/a.pdf");
  });

  it("keeps a failed parse on record as a file, and never as usable", () => {
    const p = presenceFromRows({ storage_path: "u/a.pdf" }, true, {
      parse_status: "failed",
      source_storage_path: "u/a.pdf",
    });
    // On record: the review screen can name the file that failed and offer to replace it.
    expect(p.hasUpload).toBe(true);
    expect(p.storagePath).toBe("u/a.pdf");
    // Not usable: nothing may treat this as a resume the product can score.
    expect(p.usable).toBe(false);
  });

  it("still counts an upload whose parse row has not been written yet", () => {
    const p = presenceFromRows({ storage_path: "u/a.pdf" }, true, null);
    expect(p.hasUpload).toBe(true);
    expect(p.usable).toBe(false);
  });

  it("counts a parsed profile when the pointer cannot be read", () => {
    const p = presenceFromRows(null, false, { parse_status: "parsed", source_storage_path: "u/a.pdf" });
    expect(p.hasUpload).toBe(true);
    expect(p.usable).toBe(true);
  });
});
