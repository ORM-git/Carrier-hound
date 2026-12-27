import { describe, expect, it } from "vitest";
import { extractRemoteTimezoneConstraint as x, remoteTimezoneIngestColumns as cols } from "../remoteTimezoneConstraint";

const desc = (d: string) => x({ description: d });

describe("remote timezone constraint", () => {
  it("reads UTC/GMT offsets", () => {
    expect(desc("Work within UTC+1 to UTC+3.")?.utc_offsets_minutes).toEqual([60, 180]);
    expect(desc("Hours aligned to GMT-5.")?.utc_offsets_minutes).toEqual([-300]);
    expect(desc("Based in UTC+5:30 time zone")?.utc_offsets_minutes).toEqual([330]);
  });
  it("reads named zones in a time zone sentence", () => {
    const r = desc("You must work in PST or EST time zones.");
    expect(r?.named_zones).toEqual(["EST", "PST"]);
    expect(r?.utc_offsets_minutes).toEqual([-480, -300]);
  });
  it("keeps ambiguous abbreviations by name only", () => {
    const r = desc("Overlap with IST working hours is required.");
    expect(r?.named_zones).toEqual(["IST"]);
    expect(r?.utc_offsets_minutes).toEqual([]);
    expect(r?.overlap_required).toBe(true);
  });
  it("reads within N hours", () => {
    expect(desc("Candidates must be within 3 hours of CET time zone.")?.within_hours).toBe(3);
  });
  it("ignores abbreviations outside a time zone context", () => {
    expect(desc("Our CEST product line and EST. 1998 history.")).toBeNull();
  });
  it("plain Remote or overlap wording alone is null", () => {
    expect(x({ location: "Remote" })).toBeNull();
    expect(desc("Some overlap with the team is expected.")).toBeNull();
    expect(x({})).toBeNull();
  });
  it("rejects impossible offsets", () => {
    expect(desc("Hours UTC+25")).toBeNull();
  });
  it("only remote jobs get a value", () => {
    expect(cols({ description: "Work in PST time zone", remote: false }).remote_timezone_constraint).toBeNull();
    expect(cols({ description: "Work in PST time zone", remote: true }).remote_timezone_constraint).not.toBeNull();
  });
  it("a bare UTC/GMT word or 'based in' is not enough for a zone", () => {
    expect(desc("Our servers run on UTC and logs are stored in GMT.")).toBeNull();
    expect(desc("We are based in EST and love it.")).toBeNull();
    expect(desc("Team based in PST.")).toBeNull();
  });
  it("hours of / within N hours alone does not qualify an abbreviation", () => {
    expect(desc("Be within 3 hours of CET.")).toBeNull();
  });
  it("working hours and overlap phrases qualify", () => {
    expect(desc("Core hours 9-5 PST.")?.named_zones).toEqual(["PST"]);
    expect(desc("Business hours in CET are expected.")?.named_zones).toEqual(["CET"]);
  });
  it("an explicit offset still counts without a phrase", () => {
    expect(desc("Hours UTC+2")?.utc_offsets_minutes).toEqual([120]);
  });
});
