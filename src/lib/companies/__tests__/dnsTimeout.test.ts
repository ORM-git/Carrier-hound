import { describe, expect, it } from "vitest";
import { resolveAndValidateHost } from "../logoResolver";

describe("host resolution deadline", () => {
  it("abandons a lookup that never answers instead of awaiting it", async () => {
    // A resolver that hangs is what a dead domainname looks like: no error, no answer.
    const hanging = () => new Promise<Array<{ address: string; family: number }>>(() => {});
    const started = Date.now();
    await expect(resolveAndValidateHost("dead.example", hanging, 50)).rejects.toThrow(/DNS lookup timed out/);
    // The deadline, not the (never-arriving) answer, is what ends the call.
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("returns the resolved address when the lookup answers in time", async () => {
    const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
    const result = await resolveAndValidateHost("alive.example", lookup, 5000);
    expect(result.resolvedIp).toBe("93.184.216.34");
  });

  it("still refuses a private address", async () => {
    const lookup = async () => [{ address: "10.0.0.7", family: 4 }];
    await expect(resolveAndValidateHost("internal.example", lookup, 5000)).rejects.toThrow(/private/i);
  });
});
