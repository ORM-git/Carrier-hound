// @vitest-environment jsdom
// MetaPixel: the pixel stays silent until the cookie notice is accepted, and the consent event
// CookieNotice dispatches is what turns it on for the page the visitor is already reading.
// The facade is mocked - this tests the wiring, not Meta's script.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  nav: { pathname: "/jobs" },
  consent: { granted: false },
  facade: {
    loadMetaPixel: vi.fn(() => true),
    metaTrack: vi.fn(() => true),
    metaTrackPricingView: vi.fn(() => true),
  },
}));

vi.mock("next/navigation", () => ({ usePathname: () => mocks.nav.pathname }));
vi.mock("@/lib/analytics/metaPixel", () => mocks.facade);
vi.mock("@/lib/analytics/cookieConsent", () => ({ readCookieConsent: () => mocks.consent.granted }));

import MetaPixel from "../MetaPixel";
import { COOKIE_CONSENT_EVENT } from "@/components/CookieNotice";

const facade = mocks.facade;

/** The consent event CookieNotice fires when OK is pressed (and again when it re-measures). */
const fireConsentEvent = async () => {
  await act(async () => {
    window.dispatchEvent(new CustomEvent(COOKIE_CONSENT_EVENT));
  });
};

beforeEach(() => {
  mocks.nav.pathname = "/jobs";
  mocks.consent.granted = false;
  Object.values(facade).forEach((f) => f.mockReset());
  facade.loadMetaPixel.mockReturnValue(true);
  facade.metaTrack.mockReturnValue(true);
  facade.metaTrackPricingView.mockReturnValue(true);
});

afterEach(() => {
  cleanup();
});

describe("MetaPixel before consent", () => {
  it("loads nothing and sends no event, the PageView included", () => {
    render(<MetaPixel />);
    expect(facade.loadMetaPixel).not.toHaveBeenCalled();
    expect(facade.metaTrack).not.toHaveBeenCalled();
    expect(facade.metaTrackPricingView).not.toHaveBeenCalled();
  });

  it("stays silent on /pricing too", () => {
    mocks.nav.pathname = "/pricing";
    render(<MetaPixel />);
    expect(facade.metaTrack).not.toHaveBeenCalled();
    expect(facade.metaTrackPricingView).not.toHaveBeenCalled();
  });
});

describe("MetaPixel when consent lands mid-session", () => {
  it("loads the pixel and counts the page the visitor is already on, once", async () => {
    render(<MetaPixel />);
    mocks.consent.granted = true;
    await fireConsentEvent();

    expect(facade.loadMetaPixel).toHaveBeenCalledTimes(1);
    expect(facade.metaTrack).toHaveBeenCalledTimes(1);
    expect(facade.metaTrack).toHaveBeenCalledWith("PageView");
  });

  it("does not count the same page twice when the notice fires the event again", async () => {
    render(<MetaPixel />);
    mocks.consent.granted = true;
    await fireConsentEvent();
    await fireConsentEvent();

    expect(facade.metaTrack).toHaveBeenCalledTimes(1);
  });

  it("counts the next route change after consent, and the pricing view on /pricing", async () => {
    const { rerender } = render(<MetaPixel />);
    mocks.consent.granted = true;
    await fireConsentEvent();

    mocks.nav.pathname = "/pricing";
    await act(async () => {
      rerender(<MetaPixel />);
    });

    expect(facade.metaTrack).toHaveBeenCalledTimes(2);
    expect(facade.metaTrack).toHaveBeenLastCalledWith("PageView");
    expect(facade.metaTrackPricingView).toHaveBeenCalledTimes(1);
  });
});

describe("MetaPixel for a visitor who already consented", () => {
  it("loads and counts the first page on mount", async () => {
    mocks.consent.granted = true;
    render(<MetaPixel />);
    await act(async () => {});

    expect(facade.loadMetaPixel).toHaveBeenCalledTimes(1);
    expect(facade.metaTrack).toHaveBeenCalledTimes(1);
    expect(facade.metaTrack).toHaveBeenCalledWith("PageView");
  });
});
