// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";
import CompanyLogo, { FAILED_LOGO_TTL_MS } from "../CompanyLogo";

// jsdom never loads images and reports every image element as complete with naturalWidth 0. Model a real browser:
// a freshly mounted image is still loading (complete = false) unless a test says otherwise.
beforeEach(() => {
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Failures are remembered per URL for the page session, so every test uses its own URLs.
let n = 0;
const url = () => `https://broken.invalid/logo-${++n}.png`;
const dom = () => `acme${++n}.com`;

describe("CompanyLogo", () => {
  it("broken stored logo with no domain falls back to the letter tile (onError)", () => {
    const logo = url();
    const { container } = render(<CompanyLogo company="Acme" logoUrl={logo} />);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toBe(logo);
    fireEvent.error(img);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("A");
  });

  it("broken stored logo tries the company domain, then the letter tile", () => {
    const d = dom();
    const { container } = render(<CompanyLogo company="Acme" logoUrl={url()} domain={`www.${d}`} />);
    fireEvent.error(container.querySelector("img")!);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toBe(`https://unavatar.io/${d}?fallback=false`);
    fireEvent.error(img);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("A");
  });

  it("image already complete with naturalWidth 0 on mount (CSP / cached failure, no error event) -> tile", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(0);
    const { container } = render(<CompanyLogo company="Acme" logoUrl={url()} domain={dom()} />);
    // both candidates are rejected on mount without any event firing
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("A");
  });

  it("load event with naturalWidth 0 -> tile", () => {
    const { container } = render(<CompanyLogo company="Acme" logoUrl={url()} />);
    const img = container.querySelector("img")!;
    vi.spyOn(img, "naturalWidth", "get").mockReturnValue(0);
    fireEvent.load(img);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("A");
  });

  it("a successful load keeps the image", () => {
    const logo = url();
    const { container } = render(<CompanyLogo company="Acme" logoUrl={logo} />);
    const img = container.querySelector("img")!;
    // Both edges: the size rule now refuses an image unless width AND height clear 32px, and jsdom reports
    // naturalHeight 0 unless it is mocked. A real 128px logo has both, so the fixture gives it both - the
    // intent of the test is that a good image survives onLoad, not that a zero-height one does.
    vi.spyOn(img, "naturalWidth", "get").mockReturnValue(128);
    vi.spyOn(img, "naturalHeight", "get").mockReturnValue(128);
    fireEvent.load(img);
    expect(container.querySelector("img")!.getAttribute("src")).toBe(logo);
  });

  it("once failed, stays on the tile across remounts and unrelated prop changes", () => {
    const logo = url();
    const first = render(<CompanyLogo company="Acme" logoUrl={logo} />);
    fireEvent.error(first.container.querySelector("img")!);
    first.rerender(<CompanyLogo company="Acme Inc" logoUrl={logo} className="w-8 h-8" />);
    expect(first.container.querySelector("img")).toBeNull();
    first.unmount();
    const again = render(<CompanyLogo company="Acme" logoUrl={logo} />);
    expect(again.container.querySelector("img")).toBeNull();
    expect(again.container.textContent).toBe("A");
  });

  it("two mounted instances sharing a failing URL both fall back once each errors", () => {
    const logo = url();
    const { container } = render(
      <>
        <CompanyLogo company="Acme" logoUrl={logo} />
        <CompanyLogo company="Acme" logoUrl={logo} />
      </>
    );
    const imgs = container.querySelectorAll("img");
    expect(imgs.length).toBe(2);
    fireEvent.error(imgs[0]);
    fireEvent.error(imgs[1]);
    expect(container.querySelectorAll("img").length).toBe(0);
    expect(container.textContent).toBe("AA");
  });

  it("stored domain wins over the apply URL, and ATS domains are ignored", () => {
    const d = dom();
    const { container, rerender } = render(
      <CompanyLogo company="Acme" domain={d} applyUrl="https://other.com/job" />
    );
    expect(container.querySelector("img")!.getAttribute("src")).toContain(`unavatar.io/${d}`);

    rerender(<CompanyLogo company="Acme" domain="boards.greenhouse.io" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("A");
  });

  it("aggregator apply URLs never become the fallback logo domain (exact and subdomain)", () => {
    for (const apply of [
      "https://www.linkedin.com/jobs/view/123",
      "https://linkedin.com/jobs/view/123",
      "https://in.indeed.com/viewjob?jk=123",
      "https://indeed.com/viewjob?jk=123",
      "https://www.naukri.com/job-listings-123",
      "https://naukri.com/job-listings-123",
    ]) {
      const { container, unmount } = render(
        <CompanyLogo company="Global Payments" logoUrl={null} applyUrl={apply} />
      );
      expect(container.querySelector("img")).toBeNull();
      expect(container.textContent).toBe("G");
      unmount();
    }
  });

  it("employer domains are preserved: real company apply URLs still resolve to a domain logo", () => {
    const d = dom();
    const { container, unmount } = render(
      <CompanyLogo company="Acme" logoUrl={null} applyUrl={`https://careers.${d}/jobs/1`} />
    );
    expect(container.querySelector("img")!.getAttribute("src")).toBe(
      `https://unavatar.io/careers.${d}?fallback=false`
    );
    unmount();
    // Look-alike domains that merely contain an aggregator name are NOT excluded.
    const { container: c2 } = render(
      <CompanyLogo company="Acme" logoUrl={null} applyUrl="https://notlinkedin.com/jobs/1" />
    );
    expect(c2.querySelector("img")!.getAttribute("src")).toBe(
      "https://unavatar.io/notlinkedin.com?fallback=false"
    );
  });

  // Shapes from the 25 Nov 2026 owner evidence (ElevenLabs duplicates, Qonto). Controlled, not live.
  it("ElevenLabs favicon duplicate: the stored company logo is tried before the CSP-blocked job favicon", () => {
    const store = url();
    const favicon = url();
    const { container } = render(<CompanyLogo company="ElevenLabs" companyLogoUrl={store} logoUrl={favicon} domain={dom()} />);
    expect(container.querySelector("img")!.getAttribute("src")).toBe(store);
  });

  it("ElevenLabs null-logo duplicate and Qonto (no domain): company logo shown, never a letter tile first", () => {
    const store = url();
    const { container } = render(<CompanyLogo company="Qonto" companyLogoUrl={store} logoUrl={store} domain={null} />);
    expect(container.querySelector("img")!.getAttribute("src")).toBe(store);
  });

  it("blocked stored company logo falls back to the job logo, then the domain, then the tile", () => {
    const store = url();
    const jobLogo = url();
    const d = dom();
    const { container } = render(<CompanyLogo company="Acme" companyLogoUrl={store} logoUrl={jobLogo} domain={d} />);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")!.getAttribute("src")).toBe(jobLogo);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")!.getAttribute("src")).toBe(`https://unavatar.io/${d}?fallback=false`);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("A");
  });

  it("all sources missing -> tile with no request", () => {
    const { container } = render(<CompanyLogo company="Acme" companyLogoUrl={null} logoUrl={null} domain={null} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("A");
  });

  it("a failure is remembered across remounts, then retried once after the TTL (no page-lifetime trap)", () => {
    const store = url();
    const t0 = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(t0);
    const first = render(<CompanyLogo company="Acme" companyLogoUrl={store} />);
    fireEvent.error(first.container.querySelector("img")!);
    first.unmount();
    now.mockReturnValue(t0 + FAILED_LOGO_TTL_MS - 1);
    const early = render(<CompanyLogo company="Acme" companyLogoUrl={store} />);
    expect(early.container.querySelector("img")).toBeNull();
    early.unmount();
    now.mockReturnValue(t0 + FAILED_LOGO_TTL_MS);
    const later = render(<CompanyLogo company="Acme" companyLogoUrl={store} />);
    expect(later.container.querySelector("img")!.getAttribute("src")).toBe(store);
    // fails again -> cached again, no retry loop within the same mount
    fireEvent.error(later.container.querySelector("img")!);
    expect(later.container.querySelector("img")).toBeNull();
  });
});
