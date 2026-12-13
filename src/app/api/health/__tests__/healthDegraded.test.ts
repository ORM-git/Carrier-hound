import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET } from "../route";

const KEY_VARS = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_KEY"] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const k of KEY_VARS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of KEY_VARS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("health names the degraded deployment instead of claiming everything is fine", () => {
  it("reports degraded, with the reason, when no service key is configured", async () => {
    const res = await GET();
    expect(res.status).toBe(200); // a degraded read is not an outage: a monitor must see the state, not a 500
    const body = await res.json();
    expect(body.status).toBe("degraded");
    expect(body.reason).toBe("no_service_key");
    expect(String(body.detail)).toMatch(/masked for every reader, including Pro/i);
  });

  it("reports ok when the service key is present", async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-present";
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.reason).toBeUndefined();
  });
});
