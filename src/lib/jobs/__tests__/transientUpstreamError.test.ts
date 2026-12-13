import { describe, expect, it } from "vitest";
import { isTransientUpstreamError } from "../transientUpstreamError";

describe("isTransientUpstreamError", () => {
  it("retries the upstream blips", () => {
    expect(isTransientUpstreamError({ code: "PGRST000", message: "failed to connect" })).toBe(true);
    expect(isTransientUpstreamError({ code: "503", message: "Service Unavailable" })).toBe(true);
    expect(isTransientUpstreamError({ message: "TypeError: fetch failed" })).toBe(true);
    expect(isTransientUpstreamError({ message: "read ECONNRESET" })).toBe(true);
    expect(isTransientUpstreamError({ code: "08006" })).toBe(true);
    expect(isTransientUpstreamError({ code: "53300", message: "too many connections" })).toBe(true);
  });

  it("never retries the statement timeout: the route's own ladder owns it", () => {
    expect(isTransientUpstreamError({ code: "57014", message: "canceling statement due to statement timeout" })).toBe(false);
    expect(isTransientUpstreamError({ message: "57014" })).toBe(false);
    expect(isTransientUpstreamError({ code: "XX000", message: "canceling statement due to statement timeout" })).toBe(false);
  });

  it("never retries a client, query or data error", () => {
    expect(isTransientUpstreamError({ code: "PGRST103" })).toBe(false);
    expect(isTransientUpstreamError({ code: "PGRST100" })).toBe(false);
    expect(isTransientUpstreamError({ code: "42P01", message: 'relation "jobs" does not exist' })).toBe(false);
    expect(isTransientUpstreamError({ code: "23505", message: "duplicate key" })).toBe(false);
    expect(isTransientUpstreamError({ code: "22P02", message: "invalid input syntax" })).toBe(false);
  });

  it("does not spend a retry on an unrecognised shape", () => {
    expect(isTransientUpstreamError({ code: "XX000" })).toBe(false);
    expect(isTransientUpstreamError({ message: "something odd" })).toBe(false);
    expect(isTransientUpstreamError(null)).toBe(false);
    expect(isTransientUpstreamError(undefined)).toBe(false);
  });
});
