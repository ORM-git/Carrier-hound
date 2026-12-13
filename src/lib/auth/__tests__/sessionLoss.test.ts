// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { consumeSessionLost, markIntentionalSignOut, noteSignedOut } from "@/lib/auth/sessionLoss";

beforeEach(() => {
  window.sessionStorage.clear();
});

describe("session loss marker", () => {
  it("a sign-out the reader asked for is not reported as a lost session", () => {
    markIntentionalSignOut();
    noteSignedOut();
    expect(consumeSessionLost()).toBe(false);
  });

  it("a sign-out nobody asked for is reported, once", () => {
    noteSignedOut();
    expect(consumeSessionLost()).toBe(true);
    expect(consumeSessionLost()).toBe(false);
  });

  it("the intentional flag does not leak into a later unexpected sign-out", () => {
    markIntentionalSignOut();
    noteSignedOut();
    noteSignedOut();
    expect(consumeSessionLost()).toBe(true);
  });
});
