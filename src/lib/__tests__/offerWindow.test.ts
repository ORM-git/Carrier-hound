import { describe, it, expect } from "vitest";
import { OFFER_MINUTES } from "@/lib/billing/offers";
import { offerCountdown } from "@/lib/billing/offerCountdown";
import { safeInternalPath } from "@/lib/billing/returnTo";

/**
 * Owner, 14 Dec 2026: the 40% offer lasts ten minutes. It was ten minutes from 5 Dec, went to 24 hours that
 * morning, was reverted that evening, and when he saw the ten-minute countdown on his own screen he said
 * "wohi rakho". The percent, the prices and the used/lapsed lock are untouched; only the window moved.
 */
describe("offer window", () => {
  it("is ten minutes, and stays inside the duration the database function accepts", () => {
    expect(OFFER_MINUTES).toBe(10);
    // public.issue_pricing_offer accepts 1 to 1440 minutes.
    expect(OFFER_MINUTES).toBeGreaterThanOrEqual(1);
    expect(OFFER_MINUTES).toBeLessThanOrEqual(1440);
  });
});

describe("offerCountdown", () => {
  it("shows hours and minutes while an hour or more is left", () => {
    expect(offerCountdown(24 * 60 * 60 * 1000)).toEqual({
      primary: "24", primaryUnit: "hr", secondary: "00", secondaryUnit: "min", text: "24h 00m",
    });
    expect(offerCountdown(23 * 60 * 60 * 1000 + 59 * 60 * 1000)).toEqual({
      primary: "23", primaryUnit: "hr", secondary: "59", secondaryUnit: "min", text: "23h 59m",
    });
  });

  it("falls back to minutes and seconds under an hour, as a short window always showed", () => {
    expect(offerCountdown(59 * 60 * 1000 + 58 * 1000)).toEqual({
      primary: "59", primaryUnit: "min", secondary: "58", secondaryUnit: "sec", text: "59:58",
    });
    expect(offerCountdown(0)).toEqual({
      primary: "00", primaryUnit: "min", secondary: "00", secondaryUnit: "sec", text: "00:00",
    });
  });

  it("never counts below zero and survives a bad reading", () => {
    expect(offerCountdown(-5000).text).toBe("00:00");
    expect(offerCountdown(Number.NaN).text).toBe("00:00");
  });
});

describe("safeInternalPath", () => {
  it("accepts a path on this site", () => {
    expect(safeInternalPath("/jobs?id=abc-123")).toBe("/jobs?id=abc-123");
    expect(safeInternalPath("/jobs")).toBe("/jobs");
  });

  it("refuses anything that would leave this site", () => {
    expect(safeInternalPath("https://evil.example/pay")).toBeNull();
    expect(safeInternalPath("//evil.example/pay")).toBeNull();
    expect(safeInternalPath("/\\evil.example/pay")).toBeNull();
    expect(safeInternalPath("/jobs\\..\\admin")).toBeNull();
    expect(safeInternalPath("javascript:alert(1)")).toBeNull();
  });

  it("refuses junk, blanks and control characters", () => {
    expect(safeInternalPath(null)).toBeNull();
    expect(safeInternalPath(undefined)).toBeNull();
    expect(safeInternalPath(42)).toBeNull();
    expect(safeInternalPath("")).toBeNull();
    expect(safeInternalPath("   ")).toBeNull();
    expect(safeInternalPath("/jobs\nLocation: https://evil.example")).toBeNull();
    expect(safeInternalPath("/" + "a".repeat(600))).toBeNull();
  });
});
