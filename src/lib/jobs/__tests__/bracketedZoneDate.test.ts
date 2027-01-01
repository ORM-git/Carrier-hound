// A posting date that names its zone in brackets is the same instant as the bare form (row 435, 28 Dec 2026).
//
// Measured on main ccf7de8f5, TZ=UTC (the Worker's zone):
//   normalizeDate("Jan 15, 2026 10:30 (IST)") -> 2026-01-15T10:30:00.000Z   (10:30 UTC, five and a half hours late)
//   normalizeDate("Jan 15, 2026 10:30 IST")   -> 2026-01-15T05:00:00.000Z   (the instant the string names)
// normalizeDate is the function that writes jobs.posted_at (scripts/ingest.ts:5508), and on an unsupported format it
// falls through to parseLegacyDateInUtc, which appends " UTC" and lets V8 parse the string: V8 ignores the
// parenthetical and reads the wall clock as UTC. resolveNamedZone never sees the token, because the last character is
// the closing bracket and its suffix rule needs the token at the end.
//
// The cells below are on the write path, not on resolveNamedZone alone: a test of the resolver stays green if
// normalizeDate stops reading it, and the wrong instant is what a reader gets.
import { describe, expect, it } from "vitest";
import { normalizeDate } from "../../../../scripts/utils/sanitizer";
import { NAMED_ZONE_OFFSETS, normalizeDateWithProvenance, resolveNamedZone } from "@/lib/jobs/dateProvenance";

/** The instant the bare form names, which is the instant the bracketed form has to name too. */
const bare = (input: string) => normalizeDate(input);

describe("a bracketed zone names the same instant as the bare one", () => {
  it.each([
    ["(IST) with a comma after the month", "Jan 15, 2026 10:30 (IST)", "Jan 15, 2026 10:30 IST", "2026-01-15T05:00:00.000Z"],
    ["(GMT)", "Jan 15, 2026 10:30 (GMT)", "Jan 15, 2026 10:30 GMT", "2026-01-15T10:30:00.000Z"],
    ["[IST] in square brackets", "Jan 15, 2026 10:30 [IST]", "Jan 15, 2026 10:30 IST", "2026-01-15T05:00:00.000Z"],
    ["(IST) before a trailing comma", "Jan 15, 2026 10:30 (IST),", "Jan 15, 2026 10:30 IST", "2026-01-15T05:00:00.000Z"],
    ["a day-first date", "15 Jan 2026 10:30 (IST)", "15 Jan 2026 10:30 IST", "2026-01-15T05:00:00.000Z"],
    ["an ISO-shaped date", "2026-01-15 10:30 (IST)", "2026-01-15 10:30 IST", "2026-01-15T05:00:00.000Z"],
    [
      "the zone's full name",
      "Jan 15, 2026 10:30 (India Standard Time)",
      "Jan 15, 2026 10:30 IST",
      "2026-01-15T05:00:00.000Z",
    ],
  ])("%s", (_, bracketed, plain, expected) => {
    // The bare form is asserted too, so a cell cannot pass by both halves being wrong in the same direction.
    expect(bare(plain), "the bare form names this instant").toBe(expected);
    expect(bare(bracketed), "and the bracketed form names the same one").toBe(expected);
    expect(normalizeDateWithProvenance(bracketed), "and the provenance says the zone was read, not guessed").toEqual({
      iso: expected,
      tzProvenance: "explicit-offset",
    });
  });

  it("answers every zone the table knows, bracketed and bare, to the same instant", () => {
    // The row asks for the bracketed form of every named zone, not the ones this lane happened to type out.
    for (const zone of Object.keys(NAMED_ZONE_OFFSETS)) {
      const plain = `Jan 15, 2026 10:30 ${zone}`;
      const bracketed = `Jan 15, 2026 10:30 (${zone})`;
      expect(bare(bracketed), `${zone} in brackets`).toBe(bare(plain));
      expect(bare(bracketed), `${zone} resolves at all`).not.toBeNull();
    }
  });

  it("does not become a licence to strip any trailing parenthesis", () => {
    // The guard that keeps the unwrap from accepting everything: only a token the table knows is unwrapped. "(Remote)"
    // is not a zone, so the resolver still declines it. (The write path still reads it as UTC through the legacy
    // fallback - a separate defect, recorded in row 435's body, not fixed here.)
    for (const token of ["(Remote)", "(Hybrid)", "(Contract)"]) {
      expect(resolveNamedZone(`Jan 15, 2026 10:30 ${token}`), token).toBeNull();
      // Unchanged by this fix: the legacy fallback still reads the wall clock as UTC. That is the general defect
      // underneath this row (row 435's body), and it needs its own card.
      expect(bare(`Jan 15, 2026 10:30 ${token}`), `${token} is not turned into a zone`).toBe("2026-01-15T10:30:00.000Z");
    }
    // Square brackets are fatal to the legacy parse as well, so a non-zone in them answers nothing rather than a guess.
    expect(resolveNamedZone("Jan 15, 2026 10:30 [onsite]")).toBeNull();
    expect(bare("Jan 15, 2026 10:30 [onsite]")).toBeNull();
  });
});
