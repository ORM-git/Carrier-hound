import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEGRADED_NO_SERVICE_KEY, resetServiceKeyWarningForTests, serviceKeyPresent, warnMissingServiceKeyOnce } from "../serviceKeyGuard";

beforeEach(() => {
  resetServiceKeyWarningForTests();
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_SERVICE_KEY;
});

describe("the missing-service-key warning is loud once, not once per request", () => {
  it("warns on the first call and stays quiet after, however many requests follow", () => {
    const warn = vi.fn();
    const log = { warn };
    expect(warnMissingServiceKeyOnce(log)).toBe(true);
    for (let i = 0; i < 25; i++) expect(warnMissingServiceKeyOnce(log)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/service key absent/i);
    expect(warn.mock.calls[0][1]).toMatchObject({ reason: DEGRADED_NO_SERVICE_KEY });
  });

  it("reads presence from either key name", () => {
    expect(serviceKeyPresent()).toBe(false);
    process.env.SUPABASE_SERVICE_KEY = "k";
    expect(serviceKeyPresent()).toBe(true);
    delete process.env.SUPABASE_SERVICE_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "k";
    expect(serviceKeyPresent()).toBe(true);
  });
});
