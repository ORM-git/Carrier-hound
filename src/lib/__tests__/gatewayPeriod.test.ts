import { describe, it, expect } from "vitest";
import { readGatewayPeriod } from "@/lib/billing/gatewayPeriod";

/** Unix seconds for 2027-01-01T00:00:00Z and 2027-02-01T00:00:00Z (a 31-day paid month). */
const JAN_1_2027 = 1798761600;
const FEB_1_2027 = 1801440000;

describe("readGatewayPeriod", () => {
  it("returns the gateway's paid period in ISO, so a 31-day month is honoured", () => {
    const period = readGatewayPeriod({ current_start: JAN_1_2027, current_end: FEB_1_2027 });
    expect(period.start).toBe("2027-01-01T00:00:00.000Z");
    expect(period.end).toBe("2027-02-01T00:00:00.000Z");
    // The gap this closes: 31 days of paid period, 30 days of plan duration.
    const days = (Date.parse(period.end!) - Date.parse(period.start!)) / 86_400_000;
    expect(days).toBe(31);
  });

  it("accepts numeric strings, which is how some payload copies arrive", () => {
    expect(readGatewayPeriod({ current_end: String(FEB_1_2027) }).end).toBe("2027-02-01T00:00:00.000Z");
  });

  it("treats a milliseconds value as absent rather than moving the window by decades", () => {
    expect(readGatewayPeriod({ current_end: FEB_1_2027 * 1000 }).end).toBeNull();
  });

  it("treats missing, zero, negative and non-numeric values as absent", () => {
    expect(readGatewayPeriod({}).end).toBeNull();
    expect(readGatewayPeriod({ current_end: 0 }).end).toBeNull();
    expect(readGatewayPeriod({ current_end: -1 }).end).toBeNull();
    expect(readGatewayPeriod({ current_end: "not-a-date" }).end).toBeNull();
    expect(readGatewayPeriod(null).end).toBeNull();
    expect(readGatewayPeriod(undefined).start).toBeNull();
  });

  it("reports each bound independently", () => {
    expect(readGatewayPeriod({ current_end: FEB_1_2027 })).toEqual({
      start: null,
      end: "2027-02-01T00:00:00.000Z",
    });
  });
});
