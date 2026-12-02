// @vitest-environment jsdom
// Row 44 rollout: Similar cards use the same logo fallback chain as job cards (stored company logo ->
// job logo -> employer domain -> neutral tile; ATS/aggregator hosts never supply a logo), and a card whose
// logo cannot render reports onSimilarLogoUnresolved so the caller hides it. Locked viewers get masked tiles only.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import JobDetailView from "../JobDetailView";
import type { LiveJob } from "@/lib/jobs/service";

vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "#"} {...p}>{children}</a> }));

// jsdom reports every image as complete with naturalWidth 0; model a real browser still loading.
beforeEach(() => {
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const job = (over: Partial<LiveJob> = {}): LiveJob => ({
  id: "main-1", title: "Staff Engineer", company: "Main Co", location: "Remote", date: new Date().toISOString(), postedAt: new Date().toISOString(),
  salary: "", category: "engineering", remote: true, country: "US", type: "full-time", directSource: true,
  applyUrl: "https://careers.mainco.invalid/1", description: "FIXTURE", skills: [], companyDomain: "mainco.invalid", ...over,
});

const sim = (id: string, over: Partial<LiveJob> = {}): LiveJob =>
  job({ id, title: `Similar ${id}`, company: `Sim Co ${id}`, applyUrl: `https://careers.${id}.invalid/apply`, companyDomain: `${id}.invalid`, ...over });

let n = 0;
const img = () => `https://cdn.fixture.invalid/logo-${++n}.png`;

const show = (similarJobs: LiveJob[], opts: { isPro?: boolean; onSimilarLogoUnresolved?: (id: string) => void } = {}) =>
  render(
    <JobDetailView
      job={job()}
      candidate={null}
      user={{ id: "u" } as any}
      isPro={opts.isPro ?? true}
      isSaved={false}
      onSave={() => {}}
      onApply={() => {}}
      onToggleApplied={() => {}}
      onBack={() => {}}
      onHide={() => {}}
      similarJobs={similarJobs}
      onSimilarLogoUnresolved={opts.onSimilarLogoUnresolved}
    />
  );

describe("Similar jobs cards: logo fallback chain and unresolved reporting (row 44 rollout)", () => {
  it("stored company logo is tried before the job-level logo", () => {
    const companyLogo = img();
    const { container } = show([sim("a", { companyLogoUrl: companyLogo, logoUrl: img() })]);
    const rail = container.querySelector('[data-testid="similar-jobs-inline"]')!;
    const el = rail.querySelector("img")!;
    expect(el.getAttribute("src")).toBe(companyLogo);
  });

  it("broken stored and job logos fall back to the employer domain, then the neutral tile", () => {
    const { container } = show([sim("b", { companyLogoUrl: img(), logoUrl: img() })]);
    const rail = container.querySelector('[data-testid="similar-jobs-inline"]')!;
    fireEvent.error(rail.querySelector("img")!);
    fireEvent.error(rail.querySelector("img")!);
    const el = rail.querySelector("img")!;
    expect(el.getAttribute("src")).toBe("https://unavatar.io/b.invalid?fallback=false");
    fireEvent.error(el);
    expect(rail.querySelector("img")).toBeNull();
  });

  it("an ATS/aggregator apply URL never becomes the logo domain: neutral tile, no request", () => {
    const { container } = show([sim("c", { companyDomain: null, logoUrl: null, companyLogoUrl: null, applyUrl: "https://boards.greenhouse.io/simc/jobs/1" })]);
    expect(container.querySelector('[data-testid="similar-jobs-inline"] img')).toBeNull();
  });

  it("852-class (no hosted logo, no domain): neutral tile and the card reports unresolved so the caller hides it", () => {
    const onSimilarLogoUnresolved = vi.fn();
    // Scraped from an ATS board with nothing stored: the ATS apply URL yields no logo domain either.
    show([sim("d", { companyDomain: null, logoUrl: null, companyLogoUrl: null, applyUrl: "https://boards.greenhouse.io/simd/jobs/1" })], { onSimilarLogoUnresolved });
    expect(onSimilarLogoUnresolved).toHaveBeenCalledWith("d");
  });

  it("every candidate failing to load reports unresolved with the job id", () => {
    const onSimilarLogoUnresolved = vi.fn();
    const { container } = show([sim("e")], { onSimilarLogoUnresolved });
    const rail = container.querySelector('[data-testid="similar-jobs-inline"]')!;
    fireEvent.error(rail.querySelector("img")!);
    expect(onSimilarLogoUnresolved).toHaveBeenCalledWith("e");
  });

  it("locked (Free/guest): masked tile only, no employer logo request and no unresolved report", () => {
    const onSimilarLogoUnresolved = vi.fn();
    const { container } = show([sim("f", { company: "Verified Employer", companyDomain: null, logoUrl: null, companyLogoUrl: null })], { isPro: false, onSimilarLogoUnresolved });
    const rail = container.querySelector('[data-testid="similar-jobs-inline"]')!;
    expect(rail.querySelector("img")).toBeNull();
    expect(rail.querySelector('[data-testid="company-logo-locked"]')).toBeTruthy();
    expect(onSimilarLogoUnresolved).not.toHaveBeenCalled();
  });
});
