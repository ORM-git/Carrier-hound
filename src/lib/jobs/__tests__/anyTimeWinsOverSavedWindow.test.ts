/**
 * The saved date window is a default, never an override (main, 28 Dec 2026).
 *
 * The display fix (#3981, then the three-surface card) made the controls honest about a window the request was
 * applying. It left the request itself applying that window after the reader declined it: "Any time" was "" in the
 * session, and `stricterDatePosted("", "3d")` returns "3d", so the reader's most explicit statement - no date window -
 * was the one statement the feed could not receive.
 *
 * These are the two values the fix turns on: what the REQUEST carries from the saved row, and what the controls print.
 * The page-level cells that prove the wiring are in `src/app/jobs/__tests__/anyTimeWinsOverSavedWindow.test.tsx`.
 */
import { describe, expect, it } from "vitest";
import { dateWindowClearedByReader, savedDateWindowFor } from "@/lib/preferences/feedConstraints";
import { effectiveDateWindow } from "@/lib/jobs/dateWindowSave";

describe("the reader's explicit 'no window'", () => {
  it("is the value every surface writes, and nothing else is", () => {
    expect(dateWindowClearedByReader("all")).toBe(true);
    expect(dateWindowClearedByReader("any")).toBe(true);
    // "" is what the session holds before the reader touches the control: not a statement, so not a decline.
    expect(dateWindowClearedByReader("")).toBe(false);
    expect(dateWindowClearedByReader(null)).toBe(false);
    expect(dateWindowClearedByReader("3d")).toBe(false);
  });

  it("stops the saved window travelling with the request", () => {
    // Cell 1, the request half: this is the value the page puts in `savedFeedScope.datePosted`. Red before the fix,
    // which sent the saved row through unchanged and let the service apply it.
    expect(savedDateWindowFor("all", "3d")).toBeNull();
    expect(savedDateWindowFor("any", "3d")).toBeNull();
  });

  it("and the default survives when the session has said nothing", () => {
    // The other direction, which is the guard: a fix that dropped the saved window for everybody would pass the cell
    // above and be wrong here.
    expect(savedDateWindowFor("", "3d")).toBe("3d");
    expect(savedDateWindowFor(null, "3d")).toBe("3d");
    // A window the reader chose still travels beside the saved one; the service applies the stricter of the two.
    expect(savedDateWindowFor("7d", "3d")).toBe("3d");
    expect(savedDateWindowFor("24h", "3d")).toBe("3d");
    expect(savedDateWindowFor("7d", null)).toBeNull();
  });

  it("is what the controls print, before the save lands", () => {
    // Cell 2, the control half: the panel row and the three surfaces read `effectiveDateWindow`, so they drop the
    // saved window on the click rather than on the next preferences read.
    expect(effectiveDateWindow("all", "3d")).toEqual({ window: "", fromSaved: false });
    expect(effectiveDateWindow("", "3d")).toEqual({ window: "3d", fromSaved: true });
  });
});
