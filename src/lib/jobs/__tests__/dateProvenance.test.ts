import { describe, expect, it } from "vitest";
import {
  DATE_PROVENANCE_VERSION,
  TZ_PROVENANCE_VALUES,
  normalizeDateWithProvenance,
} from "../dateProvenance";

describe("row 38 date timezone provenance (offline contract, unwired)", () => {
  it("is versioned", () => {
    expect(DATE_PROVENANCE_VERSION).toBe("date-provenance-v1");
  });

  it("missing input stays null with provenance missing (#761)", () => {
    for (const v of [null, undefined, "", "   "]) {
      expect(normalizeDateWithProvenance(v)).toEqual({ iso: null, tzProvenance: "missing" });
    }
  });

  it("unparseable input stays null with provenance invalid (#761)", () => {
    expect(normalizeDateWithProvenance("not a date")).toEqual({ iso: null, tzProvenance: "unsupported-format" });
    expect(normalizeDateWithProvenance("2026-13-40T99:99:00Z")).toEqual({ iso: null, tzProvenance: "invalid" });
    expect(normalizeDateWithProvenance("2026-13-40")).toEqual({ iso: null, tzProvenance: "invalid" });
    expect(normalizeDateWithProvenance("2026-11-01T25:00:00")).toEqual({ iso: null, tzProvenance: "invalid" });
  });

  it("explicit Z or offset is an exact instant and is converted to UTC", () => {
    expect(normalizeDateWithProvenance("2026-11-01T10:30:00Z")).toEqual({
      iso: "2026-11-01T10:30:00.000Z",
      tzProvenance: "explicit-offset",
    });
    expect(normalizeDateWithProvenance("2026-11-01T10:30:00+05:30")).toEqual({
      iso: "2026-11-01T05:00:00.000Z",
      tzProvenance: "explicit-offset",
    });
    expect(normalizeDateWithProvenance("2026-11-01T10:30:00.123-0400")).toEqual({
      iso: "2026-11-01T14:30:00.123Z",
      tzProvenance: "explicit-offset",
    });
  });

  it("date-only is UTC midnight with day precision, never a fake instant", () => {
    expect(normalizeDateWithProvenance("2026-11-01")).toEqual({
      iso: "2026-11-01T00:00:00.000Z",
      tzProvenance: "date-only-utc",
    });
  });

  it("ISO naive datetime is assumed UTC and says the source tz is unknown", () => {
    expect(normalizeDateWithProvenance("2026-11-01T10:30:00")).toEqual({
      iso: "2026-11-01T10:30:00.000Z",
      tzProvenance: "naive-datetime-assumed-utc",
    });
    expect(normalizeDateWithProvenance("2026-11-01 10:30:00")).toEqual({
      iso: "2026-11-01T10:30:00.000Z",
      tzProvenance: "naive-datetime-assumed-utc",
    });
    expect(normalizeDateWithProvenance("2026-11-01 10:30")).toEqual({
      iso: "2026-11-01T10:30:00.000Z",
      tzProvenance: "naive-datetime-assumed-utc",
    });
    expect(normalizeDateWithProvenance("2026-11-01T10:30:00.5")).toEqual({
      iso: "2026-11-01T10:30:00.500Z",
      tzProvenance: "naive-datetime-assumed-utc",
    });
  });

  it("the naive-datetime result does not depend on the server timezone", () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = "America/New_York";
      const a = normalizeDateWithProvenance("2026-11-01 10:30:00");
      process.env.TZ = "Pacific/Kiritimati";
      const b = normalizeDateWithProvenance("2026-11-01 10:30:00");
      expect(b).toEqual(a);
      expect(a.iso).toBe("2026-11-01T10:30:00.000Z");
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it("number (ms epoch) and Date inputs are exact instants", () => {
    expect(normalizeDateWithProvenance(Date.UTC(2026, 10, 1, 10, 30))).toEqual({
      iso: "2026-11-01T10:30:00.000Z",
      tzProvenance: "exact-instant",
    });
    expect(normalizeDateWithProvenance(new Date("2026-11-01T10:30:00+02:00"))).toEqual({
      iso: "2026-11-01T08:30:00.000Z",
      tzProvenance: "exact-instant",
    });
    expect(normalizeDateWithProvenance(NaN)).toEqual({ iso: null, tzProvenance: "invalid" });
    expect(normalizeDateWithProvenance(new Date("junk"))).toEqual({ iso: null, tzProvenance: "invalid" });
  });

  it("non-ISO formats are never guessed from server locale", () => {
    for (const v of ["11/01/2026", "Nov 1, 2026 10:30", "1 Nov 2026"]) {
      const r = normalizeDateWithProvenance(v);
      expect(r.iso).toBeNull();
      expect(r.tzProvenance).toBe("unsupported-format");
    }
  });
});

describe("TZ_PROVENANCE_VALUES (20261206i CHECK-constraint parity)", () => {
  it("lists exactly the seven contract values", () => {
    expect([...TZ_PROVENANCE_VALUES].sort()).toEqual([
      "date-only-utc",
      "exact-instant",
      "explicit-offset",
      "invalid",
      "missing",
      "naive-datetime-assumed-utc",
      "unsupported-format",
    ]);
  });

  it("every normalizeDateWithProvenance outcome is a listed value", () => {
    const samples: Array<string | number | Date | null | undefined> = [
      null, undefined, "", "not a date", "2026-11-01", "2026-11-01 10:30:00",
      "2026-11-01T10:30:00Z", "2026-11-01T10:30:00+05:30", 1730000000000, new Date(1730000000000),
    ];
    for (const s of samples) {
      expect(TZ_PROVENANCE_VALUES).toContain(normalizeDateWithProvenance(s).tzProvenance);
    }
  });
});
