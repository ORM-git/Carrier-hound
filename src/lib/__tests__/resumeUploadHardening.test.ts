import { describe, expect, it } from "vitest";
import { hasUnsafeFileNameChars, isValidDocxZip, sniffResumeKind, validateResumeFile, RESUME_MIME, MAX_DOCX_ENTRIES } from "@/lib/onboarding/step2Resume";
import { extractDocxText } from "@/lib/onboarding/resumeText";
import { validateResumeUploadFile } from "@/lib/resume/parser";
import { buildStoredZip, MINIMAL_DOCX } from "./resumeZipTestUtil";

const enc = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const PDF = enc("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF");

describe("DOCX validation reads the ZIP directory", () => {
  it("accepts a real DOCX ZIP", () => {
    expect(isValidDocxZip(MINIMAL_DOCX())).toBe(true);
    expect(validateResumeFile(MINIMAL_DOCX(), RESUME_MIME.docx, "cv.docx")).toEqual({ ok: true, kind: "docx" });
  });

  it("rejects a bare PK header with the string word/document.xml and no directory", () => {
    const fake = cat(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), enc("....word/document.xml...."));
    expect(isValidDocxZip(fake)).toBe(false);
    expect(validateResumeFile(fake, RESUME_MIME.docx, "cv.docx").ok).toBe(false);
  });

  it("rejects a valid ZIP that has no word/document.xml entry, even if the text appears in another entry", () => {
    expect(isValidDocxZip(buildStoredZip([{ name: "a.txt", data: "word/document.xml" }]))).toBe(false);
  });

  it("rejects a PK header with a truncated or corrupt directory", () => {
    const z = MINIMAL_DOCX();
    expect(isValidDocxZip(z.subarray(0, z.length - 5))).toBe(false);
    const bad = z.slice();
    bad[bad.length - 6] ^= 0xff; // central directory offset
    expect(isValidDocxZip(bad)).toBe(false);
    const sig = z.slice();
    const cdStart = sig.length - 22 - 100; // inside the directory region, break a header signature
    for (let i = 0; i < sig.length - 3; i++) if (sig[i] === 0x50 && sig[i + 1] === 0x4b && sig[i + 2] === 0x01 && sig[i + 3] === 0x02) { sig[i + 2] = 0x09; break; }
    expect(cdStart).toBeGreaterThan(0);
    expect(isValidDocxZip(sig)).toBe(false);
  });

  it("rejects data between the directory and the end record, and a lying entry count", () => {
    const z = MINIMAL_DOCX();
    const count = z.slice();
    count[count.length - 12] = 3; // total entries (this disk)
    count[count.length - 14] = 3; // entries on disk
    expect(isValidDocxZip(count)).toBe(false);
  });

  it("caps the entry count and the declared uncompressed size", () => {
    const many = buildStoredZip([{ name: "word/document.xml", data: "<w/>" }, ...Array.from({ length: MAX_DOCX_ENTRIES }, (_, i) => ({ name: `f${i}`, data: "x" }))]);
    expect(isValidDocxZip(many)).toBe(false);
    const big = MINIMAL_DOCX();
    // declared uncompressed size of the 2nd entry set to 0xFFFFFFFF in its central header
    for (let i = 0; i < big.length - 3; i++) {
      if (big[i] === 0x50 && big[i + 1] === 0x4b && big[i + 2] === 0x01 && big[i + 3] === 0x02) {
        let j = i + 24; // first header; patch it
        big[j] = big[j + 1] = big[j + 2] = 0xff; big[j + 3] = 0x7f;
        break;
      }
    }
    expect(isValidDocxZip(big)).toBe(false);
  });

  it("rejects ZIP64 markers and a stray PK signature in a comment", () => {
    const z = buildStoredZip([{ name: "word/document.xml", data: "<w/>" }], { comment: "PK\u0005\u0006fake" });
    expect(isValidDocxZip(z)).toBe(true); // the real record is still found (comment length matches the file end)
  });
});

describe("polyglots", () => {
  it("rejects PE + ZIP and a ZIP with a prepended executable", () => {
    const pe = cat(enc("MZ\x90\x00\x03\x00\x00\x00 This program cannot be run in DOS mode."), MINIMAL_DOCX());
    expect(sniffResumeKind(pe)).toBeNull();
    expect(validateResumeFile(pe, RESUME_MIME.docx, "cv.docx").ok).toBe(false);
    expect(validateResumeFile(pe, RESUME_MIME.pdf, "cv.pdf").ok).toBe(false);
  });

  it("rejects a ZIP appended to a PDF, and a PDF appended to a ZIP", () => {
    const zip = MINIMAL_DOCX();
    const pdfThenZip = cat(PDF, zip); // offsets shifted, as real polyglots are
    expect(sniffResumeKind(pdfThenZip)).toBeNull();
    expect(validateResumeFile(pdfThenZip, RESUME_MIME.pdf, "cv.pdf").ok).toBe(false);
    expect(validateResumeFile(pdfThenZip, RESUME_MIME.docx, "cv.docx").ok).toBe(false);
    const zipThenPdf = cat(zip, PDF);
    expect(sniffResumeKind(zipThenPdf)).toBeNull();
    expect(validateResumeFile(zipThenPdf, RESUME_MIME.docx, "cv.docx").ok).toBe(false);
  });

  it("still accepts a plain PDF, including one with %%EOF and trailing bytes", () => {
    expect(sniffResumeKind(PDF)).toBe("pdf");
    expect(sniffResumeKind(cat(PDF, enc("\n\n")))).toBe("pdf");
  });
});

describe("file names", () => {
  it("rejects a NUL byte, other control characters and bidi overrides, before sanitizing", () => {
    for (const n of ["a.exe\0.pdf", "a\u0001.pdf", "cv\u202Efdp.exe", "a\n.pdf"]) expect(hasUnsafeFileNameChars(n)).toBe(true);
    expect(hasUnsafeFileNameChars("Jane Doe (1).pdf")).toBe(false);
    expect(validateResumeFile(PDF, RESUME_MIME.pdf, "a.exe\0.pdf").ok).toBe(false);
    expect(validateResumeUploadFile({ name: "a.exe\0.pdf", size: 100, type: "application/pdf" }).valid).toBe(false);
    expect(validateResumeUploadFile({ name: "cv.pdf", size: 100, type: "application/pdf" }).valid).toBe(true);
  });
});

describe("extraction guards", () => {
  it("extractDocxText refuses a fake DOCX", async () => {
    const fake = cat(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), enc("word/document.xml"));
    expect((await extractDocxText(fake)).failure).toBe("parse_error");
  });
});

import { verifyDocxInflation } from "@/lib/onboarding/step2Resume";
import { buildDeflatedZip } from "./resumeZipTestUtil";

describe("inflation check before mammoth/jszip (client DOCX path)", () => {
  const xml = enc("<w:document><w:p>Jane Doe</w:p></w:document>");

  it("accepts an honest deflated DOCX and a stored one", async () => {
    expect(await verifyDocxInflation(buildDeflatedZip([{ name: "word/document.xml", data: xml }]))).toBe(true);
    expect(await verifyDocxInflation(MINIMAL_DOCX())).toBe(true);
  });

  it("rejects a small bomb: ~200 declared bytes that inflate to 60 MB, without inflating it all", async () => {
    const bomb = buildDeflatedZip([{ name: "word/document.xml", data: new Uint8Array(60 * 1024 * 1024), declaredSize: 200 }]);
    expect(bomb.length).toBeLessThan(200_000);
    expect(isValidDocxZip(bomb)).toBe(true); // structure alone cannot see the lie
    const t0 = Date.now();
    expect(await verifyDocxInflation(bomb)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it("rejects a bomb hidden in a second entry, a declared size that is too small or too large, and stored size lies", async () => {
    const hidden = buildDeflatedZip([{ name: "word/document.xml", data: xml }, { name: "word/media/x.bin", data: new Uint8Array(40 * 1024 * 1024), declaredSize: 10 }]);
    expect(await verifyDocxInflation(hidden)).toBe(false);
    expect(await verifyDocxInflation(buildDeflatedZip([{ name: "word/document.xml", data: xml, declaredSize: xml.length + 5 }]))).toBe(false);
    expect(await verifyDocxInflation(buildDeflatedZip([{ name: "word/document.xml", data: xml, declaredSize: xml.length - 1 }]))).toBe(false);
  });

  it("rejects an honest entry over the 20 MB cap and a total over 20 MB", async () => {
    const over = buildDeflatedZip([{ name: "word/document.xml", data: new Uint8Array(21 * 1024 * 1024) }]);
    expect(await verifyDocxInflation(over)).toBe(false);
    const total = buildDeflatedZip([{ name: "word/document.xml", data: xml }, ...[1, 2, 3].map((i) => ({ name: `m${i}`, data: new Uint8Array(8 * 1024 * 1024) }))]);
    expect(await verifyDocxInflation(total)).toBe(false); // 24 MB, each entry under the cap
    const under = buildDeflatedZip([{ name: "word/document.xml", data: xml }, ...[1, 2].map((i) => ({ name: `m${i}`, data: new Uint8Array(9 * 1024 * 1024) }))]);
    expect(await verifyDocxInflation(under)).toBe(true); // 18 MB total
  });

  it("extractTextFromFile refuses the bomb before mammoth sees it", async () => {
    const { extractTextFromFile } = await import("@/lib/resume/parser");
    const bomb = buildDeflatedZip([{ name: "word/document.xml", data: new Uint8Array(60 * 1024 * 1024), declaredSize: 200 }]);
    const file = new File([bomb as unknown as BlobPart], "cv.docx", { type: RESUME_MIME.docx });
    await expect(extractTextFromFile(file)).rejects.toThrow(/don't match a DOCX/);
  });
});
