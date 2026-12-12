import { describe, it, expect } from "vitest";
import { getFlagDefinition, isFlagEnabled, OFF_SET_WORDS } from "@/lib/flags/flags";
import { TIER_CONTINUATION_OFF, tierContinuationEnabled } from "@/lib/jobs/feedLadder";

/**
 * The flags page told an admin the ladder was off while it was on: the registry entry said
 * strict_true / default false, and the code that actually gates treated it as on unless the value was
 * in the off set. A label that is authoritative and wrong is worse than no label, so the registry and
 * the runtime are pinned to each other here.
 */
describe("TIER_CONTINUATION_ENABLED: the registry entry and the runtime agree", () => {
  it("is registered as an on-by-default kill switch, not a switch-on flag", () => {
    expect(getFlagDefinition("TIER_CONTINUATION_ENABLED")).toMatchObject({
      rule: "off_set",
      defaultEnabled: true,
      scope: "server",
    });
  });

  it("the description says how to turn it off", () => {
    const description = getFlagDefinition("TIER_CONTINUATION_ENABLED")!.description.toLowerCase();
    expect(description).toContain("on by default");
    expect(description).toContain("turn it off");
  });

  it("isFlagEnabled matches tierContinuationEnabled for every value that matters", () => {
    const values: Array<string | undefined> = [
      undefined,
      "",
      "  ",
      "false",
      "FALSE",
      "0",
      "off",
      "OFF",
      "no",
      "disabled",
      "true",
      "1",
      "yes",
      "on",
      "anything-else",
    ];
    for (const value of values) {
      const env = value === undefined ? {} : { TIER_CONTINUATION_ENABLED: value };
      expect(isFlagEnabled("TIER_CONTINUATION_ENABLED", env), String(value)).toBe(
        tierContinuationEnabled(value)
      );
    }
  });

  it("the registry's off set is the code's off set", () => {
    expect([...OFF_SET_WORDS].sort()).toEqual([...TIER_CONTINUATION_OFF].sort());
  });
});
