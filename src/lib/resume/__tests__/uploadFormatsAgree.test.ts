// Row 186, 20 Dec 2026: the Resume page's copy promised "PDF, DOCX, TXT or MD" while its file input accepted only
// .pdf,.docx,.txt, and the upload panel in the same funnel carried a third list. A reader with a Markdown resume could
// not choose it on the surface that promises it. The accept attribute, the sentence and the validator now read one
// list, so they cannot disagree again.
import { describe, expect, it } from "vitest";
import { ALLOWED_RESUME_EXTENSIONS, RESUME_ACCEPT_ATTR, RESUME_FORMATS_COPY } from "../parser";

describe("the resume formats a reader is offered", () => {
  it("offers exactly the extensions the validator accepts", () => {
    const accepted = RESUME_ACCEPT_ATTR.split(",").map((part) => part.trim().replace(/^\./, ""));
    expect(new Set(accepted)).toEqual(ALLOWED_RESUME_EXTENSIONS);
  });

  it("names every accepted format in the sentence beside the control", () => {
    for (const ext of ALLOWED_RESUME_EXTENSIONS) {
      expect(RESUME_FORMATS_COPY.toUpperCase()).toContain(ext.toUpperCase());
    }
  });

  it("keeps MD in both, which is the pair that disagreed live", () => {
    expect(ALLOWED_RESUME_EXTENSIONS.has("md")).toBe(true);
    expect(RESUME_ACCEPT_ATTR).toContain(".md");
    expect(RESUME_FORMATS_COPY).toContain("MD");
  });
});
