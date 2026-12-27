// @vitest-environment jsdom
// The internal-session marker (owner, 17 Dec): a browser carrying cm_internal=1 is one of our QA lanes, and its
// traffic must stop counting as customer traffic. Consent-gated and fail-open like the rest of the folder.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_CONSENT_KEY } from "@/components/CookieNotice";
import {
  INTERNAL_SESSION_COOKIE,
  internalSessionProperties,
  isInternalSessionMarked,
} from "../internalSession";

const consent = (on: boolean) =>
  window.localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify({ v: 1, data: on }));

beforeEach(() => {
  window.localStorage.clear();
  document.cookie = `${INTERNAL_SESSION_COOKIE}=; path=/; max-age=0`;
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  document.cookie = `${INTERNAL_SESSION_COOKIE}=; path=/; max-age=0`;
});

describe("the internal-session marker", () => {
  it("is off for a browser that was never marked", () => {
    consent(true);
    expect(isInternalSessionMarked()).toBe(false);
    expect(internalSessionProperties()).toEqual({});
  });

  it("is on for a marked browser, and flags the session", () => {
    consent(true);
    document.cookie = `${INTERNAL_SESSION_COOKIE}=1; path=/`;
    expect(isInternalSessionMarked()).toBe(true);
    expect(internalSessionProperties()).toEqual({ $internal_or_test_user: true });
  });

  it("marks nothing without consent, even on a marked browser", () => {
    consent(false);
    document.cookie = `${INTERNAL_SESSION_COOKIE}=1; path=/`;
    expect(isInternalSessionMarked()).toBe(true);
    expect(internalSessionProperties()).toEqual({});
  });

  it("ignores a cookie that is not the marker value", () => {
    consent(true);
    document.cookie = `${INTERNAL_SESSION_COOKIE}=0; path=/`;
    expect(isInternalSessionMarked()).toBe(false);
  });

  it("fails open when reading the cookie throws", () => {
    consent(true);
    vi.spyOn(document, "cookie", "get").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(isInternalSessionMarked()).toBe(false);
    expect(internalSessionProperties()).toEqual({});
  });
});
