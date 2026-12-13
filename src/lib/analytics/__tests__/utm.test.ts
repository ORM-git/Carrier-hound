// @vitest-environment jsdom
// First-touch campaign capture: the ad parameters the visitor arrived with survive navigation,
// and a later page in the same tab never overwrites the campaign that produced the visit.
import { beforeEach, describe, expect, it } from "vitest";
import {
  ATTRIBUTION_STORAGE_KEY,
  campaignEventProperties,
  captureAttribution,
  captureLandingAttribution,
  getAttribution,
} from "../utm";

const AD_URL =
  "/?fbclid=fb-123&utm_medium=paid&utm_source=ig&utm_id=120220&utm_content=reel1&utm_term=remote&utm_campaign=dec_launch";

function visit(pathAndQuery: string, referrer = "") {
  window.history.replaceState({}, "", pathAndQuery);
  Object.defineProperty(document, "referrer", {
    configurable: true,
    get: () => referrer,
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  visit("/");
});

describe("captureLandingAttribution", () => {
  it("keeps the whole ad parameter set, including the click id and utm_id", () => {
    visit(AD_URL);
    const attribution = captureLandingAttribution();
    expect(attribution).not.toBeNull();
    expect(attribution).toMatchObject({
      utmSource: "ig",
      utmMedium: "paid",
      utmCampaign: "dec_launch",
      utmTerm: "remote",
      utmContent: "reel1",
      utmId: "120220",
      fbclid: "fb-123",
      landingPath: "/",
    });
    expect(getAttribution()).toMatchObject({ utmSource: "ig", fbclid: "fb-123" });
  });

  it("captures the other ad-platform click ids too", () => {
    visit("/?gclid=g-1&msclkid=m-1&ttclid=t-1&igshid=i-1");
    expect(captureLandingAttribution()).toMatchObject({
      gclid: "g-1",
      msclkid: "m-1",
      ttclid: "t-1",
      igshid: "i-1",
    });
  });

  it("first touch wins: a later visit in the same tab cannot replace the campaign", () => {
    visit(AD_URL);
    captureLandingAttribution();
    // Consent was given on /signup, so the pageview tracker captures again from a URL that no
    // longer carries any campaign parameter.
    visit("/signup?utm_source=newsletter&utm_campaign=other");
    captureAttribution("/signup");
    expect(getAttribution()).toMatchObject({
      utmSource: "ig",
      utmCampaign: "dec_launch",
      landingPath: "/",
    });
  });

  it("stores nothing when the visit carries neither a campaign parameter nor a referrer", () => {
    visit("/jobs");
    expect(captureLandingAttribution()).toBeNull();
    expect(window.sessionStorage.getItem(ATTRIBUTION_STORAGE_KEY)).toBeNull();
  });

  it("keeps a referrer-only visit (organic), without inventing campaign fields", () => {
    visit("/", "https://www.google.com/");
    expect(captureLandingAttribution()).toMatchObject({ referrer: "https://www.google.com/" });
    expect(getAttribution()?.utmSource).toBeUndefined();
  });

  it("caps stored values so a hostile URL cannot write an unbounded record", () => {
    visit(`/?utm_source=${"a".repeat(400)}`);
    captureLandingAttribution();
    expect(getAttribution()?.utmSource).toHaveLength(200);
  });

  it("survives a corrupt stored record instead of throwing", () => {
    window.sessionStorage.setItem(ATTRIBUTION_STORAGE_KEY, "{not json");
    expect(getAttribution()).toBeNull();
    visit(AD_URL);
    expect(captureLandingAttribution()).toMatchObject({ utmSource: "ig" });
  });
});

describe("campaignEventProperties", () => {
  it("names the values the way PostHog names them", () => {
    visit(AD_URL);
    const attribution = captureLandingAttribution();
    expect(campaignEventProperties(attribution)).toEqual({
      utm_source: "ig",
      utm_medium: "paid",
      utm_campaign: "dec_launch",
      utm_term: "remote",
      utm_content: "reel1",
      utm_id: "120220",
      fbclid: "fb-123",
    });
  });

  it("is empty without a first-touch campaign", () => {
    expect(campaignEventProperties(null)).toEqual({});
    visit("/jobs");
    captureLandingAttribution();
    expect(campaignEventProperties()).toEqual({});
  });
});
