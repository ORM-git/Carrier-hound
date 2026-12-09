import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveFeedToken } from "../service";

/**
 * Owner report 9 Dec: a signed-in Pro user whose token refresh raced or failed was served the shared
 * guest body (isPro false, all salaries masked) because the client fetched the feed without the bearer
 * token after a failed getSession(). A failed read is not a guest.
 */
describe("resolveFeedToken", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("a client that cannot be built at all is a guest, not a failure", async () => {
    const r = await resolveFeedToken(() => { throw new Error("no client in test"); });
    expect(r).toEqual({ readFailed: false, token: undefined });
  });

  it("no session and no error is a guest", async () => {
    const r = await resolveFeedToken(() => ({ auth: { getSession: async () => ({ data: { session: null } }) } }));
    expect(r).toEqual({ readFailed: false, token: undefined });
  });

  it("returns the token when the session reads", async () => {
    const r = await resolveFeedToken(() => ({ auth: { getSession: async () => ({ data: { session: { access_token: "tok-1" } } }) } }));
    expect(r).toEqual({ readFailed: false, token: "tok-1" });
  });

  it("retries once and recovers when the first read fails", async () => {
    const getSession = vi.fn()
      .mockRejectedValueOnce(new Error("refresh raced"))
      .mockResolvedValueOnce({ data: { session: { access_token: "tok-2" } } });
    const r = await resolveFeedToken(() => ({ auth: { getSession } }));
    expect(r).toEqual({ readFailed: false, token: "tok-2" });
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("recovers when the first read returns an error object", async () => {
    const getSession = vi.fn()
      .mockResolvedValueOnce({ data: { session: null }, error: new Error("AuthApiError") })
      .mockResolvedValueOnce({ data: { session: { access_token: "tok-3" } } });
    const r = await resolveFeedToken(() => ({ auth: { getSession } }));
    expect(r).toEqual({ readFailed: false, token: "tok-3" });
  });

  it("reports a failed read after exactly two attempts, never a silent guest", async () => {
    const getSession = vi.fn().mockRejectedValue(new Error("still failing"));
    const r = await resolveFeedToken(() => ({ auth: { getSession } }));
    expect(r).toEqual({ readFailed: true });
    expect(getSession).toHaveBeenCalledTimes(2);
  });
});
