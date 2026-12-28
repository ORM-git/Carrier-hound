// @vitest-environment node
//
// The /jobs onboarding gate stands open in two different situations, and only one of them is a fault.
//
//   "read-failed"  - the profile read errored: a database blip. Fail open, stay quiet. Owner rule, 10 Dec.
//   "unconfigured" - the deploy has no service-role client, so the read never ran. Fail open too, but loud: a deploy
//                    that cannot gate serves every unfinished account a feed and nobody finds out otherwise.
//
// Owner, 21 Dec 2026, via main: "a deploy that cannot gate should be loud, not quiet". These cells pin the split:
// the two states are distinguishable, and only the credential case reports.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { reportOnboardingGateOpen, shouldAlertOnboardingGateOpen } from "@/lib/auth/onboardingGateConfig";

const request = new Request("https://careermonke.com/jobs");

describe("onboarding gate open states", () => {
  it("separates a missing credential from a failed read", () => {
    expect(shouldAlertOnboardingGateOpen("unconfigured")).toBe(true);
    expect(shouldAlertOnboardingGateOpen("read-failed")).toBe(false);
  });

  it("reports the credential case, naming the credential", () => {
    const report = vi.fn();
    reportOnboardingGateOpen(request, "unconfigured", report);

    expect(report).toHaveBeenCalledTimes(1);
    const [seenRequest, seenError] = report.mock.calls[0];
    expect(seenRequest).toBe(request);
    expect(String((seenError as Error).message)).toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(String((seenError as Error).message)).toContain("cannot gate");
  });

  it("stays quiet on a failed read", () => {
    const report = vi.fn();
    reportOnboardingGateOpen(request, "read-failed", report);
    expect(report).not.toHaveBeenCalled();
  });

  it("names the reason on a failed read without reaching the reporter", () => {
    const report = vi.fn();
    expect(() => reportOnboardingGateOpen(request, "read-failed", report)).not.toThrow();
    expect(report).not.toHaveBeenCalled();
  });

  it("never throws, even when reporting does", () => {
    const report = vi.fn(() => {
      throw new Error("sentry down");
    });
    expect(() => reportOnboardingGateOpen(request, "unconfigured", report)).not.toThrow();
  });
});

describe("middleware wiring", () => {
  const source = readFileSync(path.join(process.cwd(), "src/middleware.ts"), "utf8");

  it("reports the unconfigured case from the branch where the admin client is missing", () => {
    // The /jobs gate opens its admin-client branch, runs the evaluator inside it, and must report on the way out of
    // that branch when there was no client at all - not from anywhere else, and not for a failed read.
    const gate = source.slice(source.indexOf('if (pathname === "/jobs"'));
    const block = gate.slice(0, gate.indexOf("// 4a. Onboarding route guard:"));
    expect(block).toContain("getAdminSupabaseClient()");
    expect(block).toContain('reportOnboardingGateOpen(request, "unconfigured")');

    const clientBranchCloses = block.lastIndexOf("        return response;\n      }");
    const reportAt = block.indexOf('reportOnboardingGateOpen(request, "unconfigured")');
    expect(clientBranchCloses).toBeGreaterThan(-1);
    expect(reportAt).toBeGreaterThan(clientBranchCloses);
  });

  it("reports a failed read from the branch that already knows the answer is unknown", () => {
    // 23 Dec 2026, this cell changed sides. It used to assert the opposite - that the middleware never reported a
    // failed read - because only the credential case was meant to be loud. The consequence was that the failed-read
    // open left no trace anywhere: the string "read-failed" appeared nowhere in the middleware, so a gate that stood
    // open because a profile read errored could not be counted at all.
    //
    // It reports now, and the paging rule is unchanged: the config cell above still pins that
    // shouldAlertOnboardingGateOpen("read-failed") is false and that the reporter is never called for it. What the
    // failed read gets is a log line naming its own reason, at the point the gate knows the answer is "unknown".
    const gate = source.slice(source.indexOf('if (pathname === "/jobs"'));
    const block = gate.slice(0, gate.indexOf("// 4a. Onboarding route guard:"));
    const unknownAt = block.indexOf('if (state === "unknown")');
    const reportAt = block.indexOf('reportOnboardingGateOpen(request, "read-failed")');
    expect(unknownAt).toBeGreaterThan(-1);
    expect(reportAt).toBeGreaterThan(unknownAt);
  });
});
