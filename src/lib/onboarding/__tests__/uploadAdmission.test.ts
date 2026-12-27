/**
 * #3680: a genuine first upload was refused with "Too many uploads. Please try again later."
 *
 * The route bounds uploads per account (10/hour) and per IP (30/hour). A fresh account cannot have spent its own
 * ten, so the only counter that can refuse its first upload is the IP's - and on a shared egress address 30 uploads
 * an hour is ordinary traffic. These cells are the decision that separates "this network is busy" from "this reader
 * is abusing the endpoint", plus one pin that the route still asks the question here.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decideUploadAdmission, type UploadCounter } from "@/lib/onboarding/uploadAdmission";

const counter = (allowed: boolean, currentCount: number, retryAfter = 0): UploadCounter => ({
  allowed,
  retryAfter,
  currentCount,
});

describe("decideUploadAdmission", () => {
  it("admits an upload both counters have room for", () => {
    const d = decideUploadAdmission({ user: counter(true, 3), ip: counter(true, 12) });
    expect(d).toEqual({ allowed: true, retryAfter: 0, reason: "ok" });
  });

  it("refuses an account over its own ceiling, whatever the IP says", () => {
    const d = decideUploadAdmission({ user: counter(false, 11, 1800), ip: counter(true, 4) });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("user");
    expect(d.retryAfter).toBe(1800);
  });

  it("admits a first upload when the IP is over its ceiling but the first-upload budget has room", () => {
    // The row itself: a fresh account on a busy network. currentCount 1 means this request was the account's first.
    const d = decideUploadAdmission({
      user: counter(true, 1),
      ip: counter(false, 31, 2400),
      firstUploads: counter(true, 17),
    });
    expect(d).toEqual({ allowed: true, retryAfter: 0, reason: "ok" });
  });

  it("still refuses an account that has already uploaded in the window when the IP is over its ceiling", () => {
    const d = decideUploadAdmission({
      user: counter(true, 2),
      ip: counter(false, 44, 900),
      firstUploads: counter(true, 3),
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("ip");
    expect(d.retryAfter).toBe(900);
  });

  it("refuses a first upload when the IP has spent its first-upload budget", () => {
    const d = decideUploadAdmission({
      user: counter(true, 1),
      ip: counter(false, 60, 600),
      firstUploads: counter(false, 61, 1500),
    });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("ip-first-uploads");
    expect(d.retryAfter).toBe(1500);
  });

  it("keeps the route asking this question, with the first-upload budget wired in", () => {
    const route = readFileSync(resolve(__dirname, "../../../app/api/onboarding/resume/route.ts"), "utf8");
    expect(route).toContain("decideUploadAdmission(");
    expect(route).toContain("onboarding_resume:ip-first:");
    expect(route).toContain("firstUploads: firstUploadLimit");
  });
});
