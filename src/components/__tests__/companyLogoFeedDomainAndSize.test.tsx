// @vitest-environment jsdom
// QA live, 12 Dec: on a Pro feed the first card's "logo" was unavatar.io/arbeitnow.ch - the job feed's own domain
// wearing a company-logo costume - served as a 15x15 favicon and upscaled 4.1x into the 62px tile, a soft blob next
// to crisp marks. Two rules follow: a logo URL that resolves to the source feed's own domain is never accepted, and
// an image below the intrinsic-size floor falls through to the letter tile instead of being upscaled.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import CompanyLogo, { extractDomainFromUrl, isKnownGoodLogoAsset, MIN_LOGO_EDGE_PX } from "../CompanyLogo";
import { isAtsImageUrl } from "@/lib/companies/atsImageHosts";

const logo = () => document.querySelector("img");

afterEach(cleanup);

describe("the feed's own domain is never a company logo", () => {
  it.each([
    "https://www.arbeitnow.ch/jobs/1",
    "https://www.arbeitnow.nl/jobs/6",
    "https://arbeitnow.de/jobs/7",
    "https://jobs.arbeitnow.in/jobs/8",
    "https://www.arbeitnow.com/jobs/companies/acme/x",
    "https://arbeitnow.co.uk/jobs/2",
    "https://himalayas.app/jobs/3",
    "https://www.adzuna.in/job/4",
    // Hosts the old local list refused and the shared list did not: the drift ran both ways, and naukri.com was the
    // one that reached a real feed as an employer logo before the keeper's run caught it.
    "https://www.naukri.com/job-listings-acme-1",
    "https://www.linkedin.com/jobs/view/2",
    "https://in.indeed.com/viewjob?jk=3",
    "https://careermonke.com/jobs/4",
    "https://preview-abc.netlify.app/jobs/5",
  ])("refuses %s as a logo domain", (url) => {
    expect(extractDomainFromUrl(url)).toBe("");
  });

  it("still resolves a real employer domain", () => {
    expect(extractDomainFromUrl("https://nebius.com/careers/1")).toBe("nebius.com");
  });

  it("renders the letter tile, not the feed's mark, for a feed-sourced job", () => {
    render(<CompanyLogo company="Nebius" applyUrl="https://www.arbeitnow.ch/jobs/nebius-senior-swe" />);
    expect(logo()).toBeNull();
    expect(document.body.textContent).toContain("N");
  });

  it("builds no logo candidate at all for a feed host, so nothing can paint", () => {
    render(<CompanyLogo company="Nebius" applyUrl="https://www.arbeitnow.nl/jobs/nebius-senior-swe" />);
    // The class is removed rather than rejected after the fact: no img element, and no unavatar URL anywhere in the DOM.
    expect(logo()).toBeNull();
    // No img carries an unavatar src. Asserted on the elements rather than on a serialised body string: the repo-wide
    // XSS sink audit flags a serialised-body assertion outside its one allowlisted file, and the earlier form tripped it.
    expect(Array.from(document.querySelectorAll("img")).some((img) => (img.getAttribute("src") || "").includes("unavatar"))).toBe(false);
    expect(document.body.textContent).toContain("N");
  });

  it("keeps the employer's own domain logo", () => {
    render(<CompanyLogo company="Nebius" applyUrl="https://nebius.com/careers/senior-swe" />);
    expect(logo()?.getAttribute("src")).toBe("https://unavatar.io/nebius.com?fallback=false");
  });
});

describe("an image below the intrinsic-size floor", () => {
  // A failed URL stays failed for the module's TTL, so each case needs its own URL (that cache is deliberate:
  // a broken URL must not be retried on every remount).
  const propsFor = (name: string) => ({ company: "Nebius", logoUrl: `https://cdn.example/${name}.png` });

  it("keeps the candidate invisible until its dimensions are known", () => {
    render(<CompanyLogo {...propsFor("prepaint")} />);
    const img = logo()!;
    expect(img.style.opacity).toBe("0");
    Object.defineProperty(img, "naturalWidth", { value: 256, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 256, configurable: true });
    fireEvent.load(img);
    expect(logo()!.style.opacity).toBe("1");
  });

  it("falls through to the letter tile instead of being upscaled", () => {
    render(<CompanyLogo {...propsFor("tiny")} />);
    const img = logo()!;
    Object.defineProperty(img, "naturalWidth", { value: 15, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 15, configurable: true });
    fireEvent.load(img);
    expect(logo()).toBeNull();
    expect(document.body.textContent).toContain("N");
  });

  it("keeps an image exactly at the floor", () => {
    render(<CompanyLogo {...propsFor("floor")} />);
    const img = logo()!;
    Object.defineProperty(img, "naturalWidth", { value: MIN_LOGO_EDGE_PX, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: MIN_LOGO_EDGE_PX, configurable: true });
    fireEvent.load(img);
    expect(logo()?.getAttribute("src")).toBe("https://cdn.example/floor.png");
  });

  it("rejects a wordmark strip that clears the width floor but not the height", () => {
    render(<CompanyLogo {...propsFor("wordmark")} />);
    const img = logo()!;
    Object.defineProperty(img, "naturalWidth", { value: 200, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 8, configurable: true });
    fireEvent.load(img);
    expect(logo()).toBeNull();
  });

  it("rejects a small image that was already complete before the ref attached", () => {
    // The path QA measured: complete and naturalWidth defined on the prototype, so the image is done at ref time and
    // onLoad never fires. It must reach the same verdict as the load path.
    const proto = window.HTMLImageElement.prototype as any;
    const hadComplete = Object.getOwnPropertyDescriptor(proto, "complete");
    const hadW = Object.getOwnPropertyDescriptor(proto, "naturalWidth");
    const hadH = Object.getOwnPropertyDescriptor(proto, "naturalHeight");
    Object.defineProperty(proto, "complete", { get: () => true, configurable: true });
    Object.defineProperty(proto, "naturalWidth", { get: () => 15, configurable: true });
    Object.defineProperty(proto, "naturalHeight", { get: () => 15, configurable: true });
    try {
      render(<CompanyLogo {...propsFor("precomplete")} />);
      expect(logo()).toBeNull();
      expect(document.body.textContent).toContain("N");
    } finally {
      for (const [key, desc] of [["complete", hadComplete], ["naturalWidth", hadW], ["naturalHeight", hadH]] as const) {
        if (desc) Object.defineProperty(proto, key, desc);
        else delete (proto as any)[key];
      }
    }
  });

  it("keeps a full-size image", () => {
    render(<CompanyLogo {...propsFor("full")} />);
    const img = logo()!;
    Object.defineProperty(img, "naturalWidth", { value: 256, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 256, configurable: true });
    fireEvent.load(img);
    expect(logo()?.getAttribute("src")).toBe("https://cdn.example/full.png");
  });
});

describe("the floor is settled before the browser paints", () => {
  // QA measured the old behaviour at about 2.1s: the card painted the wrong mark, then corrected it once the image
  // reported its dimensions. The floor is not something the browser should be measuring late - logoResolver already
  // refuses anything under 32px on either edge before it hosts a file, so for a logo we created the answer is known
  // before paint. For a URL we merely link to it is unknowable, and the initial is what the reader sees until the
  // image proves itself.
  const HOSTED = "https://project.supabase.co/storage/v1/object/public/company-logos/8f14e45f-ceea-467a-9d1a-3bd2b5f9f000/abc123.png";

  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co"));
  afterEach(() => vi.unstubAllEnvs());

  it("does not trust a hosted or mirrored path on a different origin", () => {
    expect(isKnownGoodLogoAsset("https://other.example/storage/v1/object/public/company-logos/logo.png")).toBe(false);
    expect(isKnownGoodLogoAsset("https://other.example/company-logos-static/logo.png")).toBe(false);
  });

  it("knows a hosted logo and a mirrored one are already above the floor", () => {
    expect(isKnownGoodLogoAsset(HOSTED)).toBe(true);
    expect(isKnownGoodLogoAsset("https://careermonke.com/company-logos-static/microsoft.png")).toBe(true);
    expect(isKnownGoodLogoAsset("/company-logos-static/microsoft.png")).toBe(true);
    // A URL we merely link to is not ours, whatever it looks like.
    expect(isKnownGoodLogoAsset("https://cdn.example/acme.png")).toBe(false);
    expect(isKnownGoodLogoAsset("https://unavatar.io/nebius.com?fallback=false")).toBe(false);
    expect(isKnownGoodLogoAsset(null)).toBe(false);
  });

  it("paints a hosted logo on the first render, with no load event and nothing to correct", () => {
    render(<CompanyLogo company="Nebius" companyLogoUrl={HOSTED} />);
    const img = logo()!;
    expect(img.getAttribute("src")).toBe(HOSTED);
    expect(img.style.opacity).toBe("1");
    // The initial is not painted under it, because there is nothing pending.
    expect(document.body.textContent).not.toContain("N");
  });

  it("paints the initial for a job logo whose size nobody knows, and never shows it undersized", () => {
    render(<CompanyLogo company="Nebius" logoUrl="https://cdn.example/unknown-size.png" />);
    expect(logo()!.style.opacity).toBe("0");
    expect(document.body.textContent).toContain("N");
    const img = logo()!;
    Object.defineProperty(img, "naturalWidth", { value: 15, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 15, configurable: true });
    fireEvent.load(img);
    // Rejected: what the reader already saw was the initial, and it stays. No upscaled favicon was ever painted.
    expect(logo()).toBeNull();
    expect(document.body.textContent).toContain("N");
  });

  it("replaces the initial the moment an unknown-size job logo clears the floor", () => {
    render(<CompanyLogo company="Nebius" logoUrl="https://cdn.example/clears.png" />);
    expect(document.body.textContent).toContain("N");
    const img = logo()!;
    Object.defineProperty(img, "naturalWidth", { value: 256, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 256, configurable: true });
    fireEvent.load(img);
    expect(logo()!.style.opacity).toBe("1");
    expect(document.body.textContent).not.toContain("N");
  });
});

describe("the shared host policy covers the arbeitnow family", () => {
  it.each([
    "https://arbeitnow.ch/x",
    "https://www.arbeitnow.nl/x",
    "https://arbeitnow.de/x",
    "https://www.arbeitnow.co.uk/x",
    "https://arbeitnow.com/x",
    "https://www.naukri.com/x",
    "https://www.linkedin.com/x",
    "https://in.indeed.com/x",
    "https://himalayas.app/x",
    "https://jobicy.com/x",
    "https://remoteok.com/x",
    "https://weworkremotely.com/x",
    "https://www.adzuna.in/x",
    "https://careermonke.com/x",
    "https://preview-abc.netlify.app/x",
  ])("denies %s as an image host", (url) => {
    expect(isAtsImageUrl(url)).toBe(true);
  });
});
