// Row 249: a native `window.confirm` is not part of the page, so a session replay shows nothing opening, no event is
// recorded while it is up, and a browser that has been told to suppress dialogs answers false without asking - the
// control then genuinely does nothing. The four reader-facing destructive controls now confirm in the page. This is
// the per-surface contract; the settings surface also has behaviour cells in
// src/app/settings/__tests__/destructiveConfirm.test.tsx, and the dialog itself has cells in confirmDialog.test.tsx.
// Admin surfaces (admin/promo-codes, admin/users/detail) are out of this row and still use the native dialog.
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

const surfaces = [
  { name: "settings: Delete Account and Delete Resume", path: "src/app/settings/page.tsx" },
  { name: "resume: delete confirmed resume facts", path: "src/app/resume/page.tsx" },
  { name: "tracker: remove an application", path: "src/components/tracker/TrackerPageInner.tsx" },
] as const;

describe("destructive controls confirm in the page (row 249)", () => {
  for (const surface of surfaces) {
    it(`${surface.name} uses the in-page dialog, never window.confirm`, () => {
      const source = readFileSync(surface.path, "utf8");
      // Comments may name the old mechanism; code may not call it.
      const withoutComments = source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(withoutComments).not.toContain("window.confirm");
      expect(withoutComments).toContain("ConfirmDialog");
    });
  }
});
