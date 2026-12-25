// @vitest-environment jsdom
// A first-time visitor was told their session had ended.
//
// Owner path, 25 Dec 2026: a guest spun the wheel on /pricing, clicked "Claim my discount", and landed on
// /login?returnTo=%2Fpricing with "Your session ended unexpectedly. Sign in again to pick up where you left off."
// They had never signed in. The message comes from `consumeSessionLost()` (login/page.tsx:97), and the flag it reads
// was set by this watcher on a SIGNED_OUT event that an anonymous visitor produces too.
//
// The watcher's job is to tell a session destroyed underneath the reader from one the reader ended. A visitor with no
// session has neither, so the cells are: no session, no message; session then sign-out, message.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { consumeSessionLost, markIntentionalSignOut } from "@/lib/auth/sessionLoss";

type Handler = (event: string, session: any) => void;
const listeners = vi.hoisted(() => [] as Handler[]);

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      onAuthStateChange: (fn: Handler) => {
        listeners.push(fn);
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
  }),
}));

const emit = async (event: string, session: any) => {
  await act(async () => { for (const fn of listeners) fn(event, session); });
};

let SessionLossWatcher: any;
let root: any;

beforeEach(async () => {
  listeners.length = 0;
  window.sessionStorage.clear();
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  SessionLossWatcher = (await import("@/components/auth/SessionLossWatcher")).default;
  await act(async () => { root.render(createElement(SessionLossWatcher)); });
});

afterEach(async () => {
  await act(async () => { root?.unmount?.(); });
  window.sessionStorage.clear();
});

describe("a visitor who never signed in is never told their session ended", () => {
  it("an anonymous SIGNED_OUT writes no loss marker", async () => {
    await emit("INITIAL_SESSION", null);
    await emit("SIGNED_OUT", null);
    expect(consumeSessionLost()).toBe(false);
  });

  it("a session that goes away is still recorded, so the existing message keeps its case", async () => {
    await emit("INITIAL_SESSION", { access_token: "t" });
    await emit("SIGNED_OUT", null);
    expect(consumeSessionLost()).toBe(true);
  });

  it("an announced sign-out is not a loss, which is the behaviour this watcher already had", async () => {
    await emit("INITIAL_SESSION", { access_token: "t" });
    markIntentionalSignOut();
    await emit("SIGNED_OUT", null);
    expect(consumeSessionLost()).toBe(false);
  });
});
