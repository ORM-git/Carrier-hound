import { describe, expect, it } from "vitest";
import { DEFAULT_GRACE_MINUTES, judgeDeployDrift } from "../driftCheck";

const MAIN = "c3eddb1353aed7629beab37d040e69c04df0e63a";
const PROD_OLD = "8ff3bbd1b15605d2d505caef09fd1e203c763457";
const PROD_FOREIGN = "6297405c11111111111111111111111111111111";

function at(iso: string): Date {
  return new Date(iso);
}

describe("deploy drift", () => {
  it("is in sync when production serves main's head", () => {
    const v = judgeDeployDrift({
      mainSha: MAIN,
      mainCommittedAt: "2026-12-23T05:52:31Z",
      production: { commit: MAIN, buildId: "abc123" },
      productionIsAncestorOfMain: true,
      now: at("2026-12-23T06:30:00Z"),
    });
    expect(v.ok).toBe(true);
    expect(v.message).toContain("In sync");
  });

  it("stays quiet while a build could still be running", () => {
    const v = judgeDeployDrift({
      mainSha: MAIN,
      mainCommittedAt: "2026-12-23T06:00:00Z",
      production: { commit: PROD_OLD, builtAt: "2026-12-23T05:41:15Z" },
      productionIsAncestorOfMain: true,
      commitsAhead: 1,
      now: at("2026-12-23T06:10:00Z"),
    });
    expect(v.ok).toBe(true);
    expect(v.message).toContain("Within the 20-minute build window");
  });

  it("fails once production is still behind after the build window, naming both shas and the direction", () => {
    const v = judgeDeployDrift({
      mainSha: MAIN,
      mainCommittedAt: "2026-12-23T06:00:00Z",
      production: { commit: PROD_OLD, builtAt: "2026-12-23T05:41:15Z" },
      productionIsAncestorOfMain: true,
      commitsAhead: 1,
      now: at("2026-12-23T06:45:00Z"),
    });
    expect(v.ok).toBe(false);
    expect(v.message).toContain("Production is behind main");
    expect(v.message).toContain(PROD_OLD.slice(0, 12));
    expect(v.message).toContain(MAIN.slice(0, 12));
    expect(v.message).toContain("did not run, or it failed silently");
  });

  it("fails immediately when production serves a commit main does not have", () => {
    const v = judgeDeployDrift({
      mainSha: MAIN,
      mainCommittedAt: "2026-12-23T06:44:00Z",
      production: { commit: PROD_FOREIGN },
      productionIsAncestorOfMain: false,
      now: at("2026-12-23T06:45:00Z"),
    });
    expect(v.ok).toBe(false);
    expect(v.message).toContain("main does not have");
    expect(v.message).toContain(PROD_FOREIGN.slice(0, 12));
  });

  it("is silent rather than red when production reports nothing at all", () => {
    const v = judgeDeployDrift({
      mainSha: MAIN,
      mainCommittedAt: "2026-12-23T06:44:00Z",
      production: null,
      productionIsAncestorOfMain: false,
      now: at("2026-12-23T06:45:00Z"),
    });
    expect(v.ok).toBe(true);
    expect(v.message).toContain("nothing to compare");
  });

  it("uses a 20 minute grace by default, because that is what makes it quiet on every merge", () => {
    expect(DEFAULT_GRACE_MINUTES).toBe(20);
  });
});
