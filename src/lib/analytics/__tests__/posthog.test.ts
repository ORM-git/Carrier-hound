// @vitest-environment jsdom
// PostHog facade: env-driven, strictly consent-gated, fail-open, id-only identify, never in the
// critical path (slim build via dynamic import, init only after window load + idle).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_CONSENT_KEY } from "@/components/CookieNotice";
import { REPLAY_BLOCK_SELECTOR, REPLAY_MASK_TEXT_SELECTOR } from "../posthog";

const posthogMock = { init: vi.fn(), capture: vi.fn(), identify: vi.fn(), reset: vi.fn(), register: vi.fn() };
vi.mock("posthog-js/dist/module.slim", () => ({ default: posthogMock }));
vi.mock("posthog-js/dist/extension-bundles", () => ({
  AnalyticsExtensions: { autocapture: class FakeAutocapture {}, historyAutocapture: class FakeHistory {} },
  SessionReplayExtensions: { sessionRecording: class FakeSessionRecording {} },
}));

const KEY = "phc_test_key";
const consent = (on: boolean) =>
  window.localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify({ v: 1, data: on }));

beforeEach(() => {
  window.localStorage.clear();
  document.cookie = "sb-ref-auth-token=; path=/; max-age=0";
  vi.resetModules();
  Object.values(posthogMock).forEach((f) => f.mockReset());
  process.env.NEXT_PUBLIC_POSTHOG_KEY = KEY;
  process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com";
  // jsdom has no requestIdleCallback; run idle work synchronously in tests.
  (window as any).requestIdleCallback = (cb: () => void) => cb();
});
afterEach(() => {
  document.cookie = "sb-ref-auth-token=; path=/; max-age=0";
  delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
  delete (window as any).requestIdleCallback;
  vi.resetModules();
});

async function freshFacade() {
  return (await import("../posthog"))!;
}

describe("posthog facade", () => {
  it("no env key: init is a no-op and the library is never touched", async () => {
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    consent(true);
    const ph = await freshFacade();
    expect(await ph.initPostHog()).toBeNull();
    ph.phCapture("login");
    expect(posthogMock.init).not.toHaveBeenCalled();
    expect(posthogMock.capture).not.toHaveBeenCalled();
  });

  it("no consent: nothing initializes or captures", async () => {
    const ph = await freshFacade();
    expect(await ph.initPostHog()).toBeNull();
    ph.phCapture("login");
    ph.phIdentify("u1");
    expect(posthogMock.init).not.toHaveBeenCalled();
    expect(posthogMock.capture).not.toHaveBeenCalled();
    expect(posthogMock.identify).not.toHaveBeenCalled();
  });

  it("consent + key: init once with the slim build, autocapture extension and manual pageviews", async () => {
    consent(true);
    const ph = await freshFacade();
    const first = await ph.initPostHog();
    expect(first).not.toBeNull();
    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    const [key, config] = posthogMock.init.mock.calls[0];
    expect(key).toBe(KEY);
    expect(config.api_host).toBe("https://us.i.posthog.com");
    expect(config.autocapture).toBe(true);
    expect(config.capture_pageview).toBe(false);
    expect(config.__extensionClasses.autocapture).toBeDefined();
    expect(config.__extensionClasses.historyAutocapture).toBeUndefined();
    // The slim build creates the recorder only when the extension class is passed explicitly.
    expect(config.__extensionClasses.sessionRecording).toBeDefined();
    // Session replay: enabled but consent-gated by init timing, console logs off, every input masked, and text
    // masked per container (17 Dec) instead of page-wide: personal surfaces carry data-ph-mask, so resume/profile
    // text stays masked while headings, filter names and button labels stay readable.
    expect(config.disable_session_recording).toBe(false);
    expect(config.enable_recording_console_log).toBe(false);
    expect(config.session_recording.maskAllInputs).toBe(true);
    expect(config.session_recording.maskTextSelector).toBe(REPLAY_MASK_TEXT_SELECTOR);
    expect(config.session_recording.maskTextSelector).toContain("[data-ph-mask]");
    // The old page-wide mask is what made replays unreadable; it must not come back by accident.
    expect(config.session_recording.maskTextSelector).not.toBe("*");
    expect(config.session_recording.blockSelector).toBe(REPLAY_BLOCK_SELECTOR);
    expect(config.session_recording.blockSelector).toContain('input[type="password"]');
    expect(config.session_recording.blockSelector).toContain("[data-ph-block]");
    expect(config.session_recording.blockSelector).toContain("razorpay");
    expect(config.session_recording.blockSelector).toContain("stripe");
    expect(await ph.initPostHog()).toBe(first);
    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    ph.phCapture("job_viewed", { jobId: "j1" });
    expect(posthogMock.capture).toHaveBeenCalledWith("job_viewed", { jobId: "j1" });
    ph.phIdentify("user-uuid-1");
    expect(posthogMock.identify).toHaveBeenCalledWith("user-uuid-1");
    ph.phReset();
    expect(posthogMock.reset).toHaveBeenCalledTimes(1);
  });

  it("disables recording before init for a known internal email in the auth cookie", async () => {
    consent(true);
    const session = JSON.stringify({ user: { id: "internal-user", email: "qa@example.org" } });
    const encoded = "base64-" + Buffer.from(session).toString("base64url");
    document.cookie = `sb-ref-auth-token=${encoded}; path=/`;
    const ph = await freshFacade();

    await ph.initPostHog();

    const config = posthogMock.init.mock.calls[0][1];
    expect(config.disable_session_recording).toBe(true);
    expect(JSON.stringify(posthogMock.init.mock.calls)).not.toContain("qa@example.org");
  });

  it("does not wait on or fail for a malformed auth cookie", async () => {
    consent(true);
    document.cookie = "sb-ref-auth-token=not-a-session; path=/";
    const ph = await freshFacade();

    await expect(ph.initPostHog()).resolves.not.toBeNull();

    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    expect(posthogMock.init.mock.calls[0][1].disable_session_recording).toBe(false);
  });

  it("init waits for idle time: no library work happens synchronously at call time", async () => {
    consent(true);
    let idle: (() => void) | null = null;
    (window as any).requestIdleCallback = (cb: () => void) => {
      idle = cb;
    };
    const ph = await freshFacade();
    const pending = ph.initPostHog();
    expect(posthogMock.init).not.toHaveBeenCalled();
    idle!();
    expect(await pending).not.toBeNull();
    expect(posthogMock.init).toHaveBeenCalledTimes(1);
  });

  // Measured 15 Dec on the live build: the jobs page fires feed_impression when the first card paints at 2.5-3.2s,
  // and the provider that calls initPostHog only mounts after window load plus idle, at 2.8-4.8s. Before this, the
  // facade dropped an event fired in that window instead of queueing it, because the queue was only used when init
  // was already in flight - so no ingest request ever appeared for the event, and every early event on a returning
  // reader's session was lost. This test is the returning reader: consent stored, nothing has asked for init yet.
  it("an event fired before anything asked for init starts init and is sent, not dropped", async () => {
    consent(true);
    const ph = await freshFacade();
    ph.phCapture("feed_impression", { card_count: 19, first_card_ms: 2600 });
    await new Promise((r) => setTimeout(r, 20));
    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    expect(posthogMock.capture).toHaveBeenCalledWith("feed_impression", { card_count: 19, first_card_ms: 2600 });
  });

  it("an identify that arrives before anything asked for the library is queued, not dropped", async () => {
    // The ordinary shape of a signed-in page load: the auth listener fires INITIAL_SESSION as soon as it resolves,
    // while the provider only asks for the library on load plus idle. This identify used to be dropped outright,
    // because pendingIdentify was set only when an init was already in flight - so the browser person never merged
    // with the Supabase user id, and a server-side payment_completed carrying that id landed on a person of its own.
    // A funnel ending at payment_completed then counts nobody. (Main, 1 Jan 2027.)
    consent(true);
    let idle: (() => void) | null = null;
    (window as any).requestIdleCallback = (cb: () => void) => {
      idle = cb;
    };
    const ph = await freshFacade();
    ph.phIdentify("u-signed-in");
    expect(posthogMock.identify).not.toHaveBeenCalled();
    if (idle) idle();
    await new Promise((r) => setTimeout(r, 0));
    expect(posthogMock.identify).toHaveBeenCalledWith("u-signed-in");
  });

  it("events and identify before init completes are queued and flushed after", async () => {
    consent(true);
    let idle: (() => void) | null = null;
    (window as any).requestIdleCallback = (cb: () => void) => {
      idle = cb;
    };
    const ph = await freshFacade();
    const pending = ph.initPostHog();
    ph.phIdentify("u-early");
    ph.phCapture("filter_changed", { path: "/jobs" });
    expect(posthogMock.capture).not.toHaveBeenCalled();
    idle!();
    await pending;
    expect(posthogMock.identify).toHaveBeenCalledWith("u-early");
    expect(posthogMock.capture).toHaveBeenCalledWith("filter_changed", { path: "/jobs" });
  });

  it("marks our own accounts at identify, and never sends the address", async () => {
    consent(true);
    const ph = await freshFacade();
    await ph.initPostHog();
    const props = await ph.internalTrafficProperties("Suryakant@CareerMonke.com");
    expect(props).toEqual({ $internal_or_test_user: true });
    ph.phIdentify("u-owner", props);
    expect(posthogMock.identify).toHaveBeenCalledWith("u-owner", { $internal_or_test_user: true });
    // The address itself is never a property value.
    expect(JSON.stringify(posthogMock.identify.mock.calls)).not.toContain("careermonke.com");
    expect(JSON.stringify(posthogMock.identify.mock.calls)).not.toContain("xbsuryakant");
  });

  it("decides internal traffic from the email: our domain, our second address, nobody else", async () => {
    const ph = await freshFacade();
    for (const email of [
      "suryakant@careermonke.com",
      "SURYAKANT@CAREERMONKE.COM",
      "someone@mail.careermonke.com",
      "instinct.qa.1797129199@example.org",
      "sq23uo+cmtest@mail.instinct.com",
      "xbsuryakant@gmail.com",
      "  xbsuryakant@gmail.com  ",
      "xbsuryakant+cmtest1@gmail.com",
      "Xbsuryakant+cmflag1202@Gmail.com",
    ]) {
      expect(await ph.internalTrafficProperties(email), email).toEqual({ $internal_or_test_user: true });
    }
    for (const email of [
      "customer@gmail.com",
      "notcareermonke.com@example.com",
      "someone@careermonke.com.evil.test",
      "someone@sub.gmail.com",
      "someone@instinct.com",
      "customer+tag@gmail.com",
      "",
      null,
      undefined,
      "@careermonke.com",
      "careermonke.com",
    ]) {
      expect(await ph.internalTrafficProperties(email as any), String(email)).toEqual({});
    }
  });

  it("the client module carries no plaintext personal address, only its digest", async () => {
    // The bundle is public JS. The domain list is readable on purpose (a domain is public); a personal address
    // must exist only as a SHA-256 digest, so this asserts on the source the browser build is made from.
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const source = readFileSync(join(process.cwd(), "src/lib/analytics/posthog.ts"), "utf8");
    expect(source).not.toContain("xbsuryakant");
    expect(source).not.toMatch(/@gmail\.com/i);
    expect(source).toContain("INTERNAL_EMAIL_SHA256");
  });

  it("an external account is identified with no properties at all", async () => {
    consent(true);
    const ph = await freshFacade();
    await ph.initPostHog();
    ph.phIdentify("u-customer", await ph.internalTrafficProperties("customer@gmail.com"));
    expect(posthogMock.identify).toHaveBeenCalledWith("u-customer");
    expect(posthogMock.identify.mock.calls[0]).toHaveLength(1);
  });

  it("the internal marker survives the pre-init queue", async () => {
    consent(true);
    let idle: (() => void) | null = null;
    (window as any).requestIdleCallback = (cb: () => void) => {
      idle = cb;
    };
    const ph = await freshFacade();
    const pending = ph.initPostHog();
    ph.phIdentify("u-early-owner", await ph.internalTrafficProperties("suryakant@careermonke.com"));
    idle!();
    await pending;
    expect(posthogMock.identify).toHaveBeenCalledWith("u-early-owner", { $internal_or_test_user: true });
  });

  it("consent revoked after init: capture and identify stop, reset still allowed", async () => {
    consent(true);
    const ph = await freshFacade();
    await ph.initPostHog();
    consent(false);
    ph.phCapture("login");
    ph.phIdentify("u1");
    expect(posthogMock.capture).not.toHaveBeenCalled();
    expect(posthogMock.identify).not.toHaveBeenCalled();
    ph.phReset();
    expect(posthogMock.reset).toHaveBeenCalledTimes(1);
  });

  it("identify carries only the user id, never PII", async () => {
    consent(true);
    const ph = await freshFacade();
    await ph.initPostHog();
    ph.phIdentify("user-uuid-2");
    expect(posthogMock.identify.mock.calls[0]).toEqual(["user-uuid-2"]);
  });

  it("a failing library load stays fail-open and later init can retry", async () => {
    consent(true);
    posthogMock.init.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const ph = await freshFacade();
    expect(await ph.initPostHog()).toBeNull();
    expect(await ph.initPostHog()).not.toBeNull();
  });
});

describe("the build super property", () => {
  const setEnv = (build?: string, commit?: string) => {
    if (build === undefined) delete process.env.NEXT_PUBLIC_CM_BUILD_ID; else process.env.NEXT_PUBLIC_CM_BUILD_ID = build;
    if (commit === undefined) delete process.env.NEXT_PUBLIC_CM_COMMIT; else process.env.NEXT_PUBLIC_CM_COMMIT = commit;
  };
  afterEach(() => setEnv(undefined, undefined));

  it("getBuildId answers \"unknown\" when the build carries neither value", async () => {
    setEnv(undefined, undefined);
    const ph = await freshFacade();
    expect(ph.getBuildId()).toBe("unknown");
  });

  it("getBuildId prefers the build id, and falls back to the commit", async () => {
    setEnv("24ed7a2cc342", "de0204d3");
    let ph = await freshFacade();
    expect(ph.getBuildId()).toBe("24ed7a2cc342");
    vi.resetModules();
    setEnv(undefined, "de0204d3");
    ph = await freshFacade();
    expect(ph.getBuildId()).toBe("de0204d3");
  });

  it("init registers the build once, as a super property", async () => {
    setEnv("24ed7a2cc342", undefined);
    consent(true);
    const ph = await freshFacade();
    await ph.initPostHog();
    expect(posthogMock.register).toHaveBeenCalledWith({ build: "24ed7a2cc342" });
  });

  it("a register that throws still leaves the initialized client in place", async () => {
    setEnv("24ed7a2cc342", undefined);
    consent(true);
    posthogMock.register.mockImplementationOnce(() => { throw new Error("boom"); });
    const ph = await freshFacade();
    expect(await ph.initPostHog()).not.toBeNull();
  });
});
