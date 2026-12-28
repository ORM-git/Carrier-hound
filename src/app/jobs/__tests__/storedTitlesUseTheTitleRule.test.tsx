// @vitest-environment jsdom
/**
 * A stored title reaches the reader through cleanJobTitle, like every title in the feed.
 *
 * Three surfaces printed the scraper's requisition string: the guest demo's cards, the saved, liked and applied tabs,
 * and the tracker's notes window. Each cell renders the surface, or builds the card it serves, and reads the title.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

const live = vi.hoisted(() => ({ rows: {} as Record<string, unknown> }));
vi.mock("@/lib/jobs/service", async () => ({
  ...(await (await import("./jobsHarness")).jobsServiceMock()),
  getLiveJobsByIds: async () => live.rows,
}));
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
// The real rule, unless a cell swaps it to see which surfaces ask it.
vi.mock("@/lib/jobs/jobTitle", async (original) => {
  const actual = await original<typeof import("@/lib/jobs/jobTitle")>();
  return { ...actual, cleanJobTitle: vi.fn(actual.cleanJobTitle) };
});

import JobsPage from "@/app/jobs/page";
import TrackerPageInner from "@/components/tracker/TrackerPageInner";
import { toDemoCard } from "@/lib/demo/demoCard";
import { toMaskedCorpusCard } from "@/lib/demo/demoCorpusPage";
import { cleanJobTitle } from "@/lib/jobs/jobTitle";

void React;

const RAW = "ECT2_Embedded-IoT-TestEngineer_VDS";
const CLEAN = "Embedded IoT Test Engineer";
// An underscore between real words, in a row of the guest demo's own stored sample.
const INNER_RAW = "Senior Associate_Resource Manangement_US Tax";
const INNER_CLEAN = "Senior Associate Resource Manangement US Tax";
const TABS = [["saved", "saved"], ["liked", "saved"], ["applied", "applied"]] as const;

/** A tracker row as the server holds it: the title is the copy taken when the job was saved. */
const stored = (stage: string, title: string, jobId: string | undefined = "fx-1") => ({
  id: "app-1",
  jobId,
  company: "Fixturecorp 1",
  title,
  location: "Bengaluru",
  stage,
  notes: "",
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
});

async function openTab(tab: string) {
  window.history.replaceState(null, "", `/jobs?tab=${tab}`);
  render(<JobsPage />);
  await flush();
}

/** Opens the notes window for the one tracked row and answers the title line under its heading. */
async function notesWindowTitle(): Promise<string | null | undefined> {
  render(<TrackerPageInner />);
  await flush();
  await act(async () => { fireEvent.click(screen.getAllByTitle("Add/Edit Notes")[0]); });
  return screen.getByRole("heading", { name: "Fixturecorp 1 Notes" }).nextElementSibling?.textContent;
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  live.rows = {};
  h.user = { id: "fx-user", email: "fixture@example.invalid" };
  h.isPro = true;
  h.desktop = true;
  h.transport = async () => page([fixtureJob(2)], false, 1);
  h.byId = async () => null;
});
afterEach(async () => {
  cleanup();
  const { cleanJobTitle: rule } = await vi.importActual<typeof import("@/lib/jobs/jobTitle")>("@/lib/jobs/jobTitle");
  vi.mocked(cleanJobTitle).mockImplementation(rule);
  window.history.replaceState(null, "", "/jobs");
});

describe("the saved, liked and applied tabs", () => {
  it.each(TABS)("the %s tab shows the clean title of a job the live read found", async (tab, stage) => {
    h.apps = [stored(stage, RAW)];
    h.byId = async (id: string) => (id === "fx-1" ? fixtureJob(1, { title: CLEAN }) : null);
    await openTab(tab);
    expect(screen.queryAllByText(RAW), "the tab printed the title copied when the job was saved").toHaveLength(0);
    expect(screen.queryAllByText(CLEAN), "the clean title is on the card").not.toHaveLength(0);
  });

  it.each(TABS)("the %s tab shows the clean title of a job the live read no longer has", async (tab, stage) => {
    h.apps = [stored(stage, RAW)];
    await openTab(tab);
    expect(screen.queryAllByText(RAW), "the tab printed the title copied when the job was saved").toHaveLength(0);
    expect(screen.queryAllByText(CLEAN), "the clean title is on the card").not.toHaveLength(0);
  });
});

describe("the tracker's notes window", () => {
  it.each([
    ["the live row answered", { "fx-1": { id: "fx-1", title: CLEAN } }],
    ["the posting is gone", {}],
  ])("shows the clean title when %s", async (_when, rows) => {
    live.rows = rows;
    h.apps = [stored("applied", RAW)];
    expect(await notesWindowTitle(), "the notes window printed the title copied when the job was saved").toBe(CLEAN);
  });
});

describe("a title the reader typed", () => {
  it("stays in their words in the tabs and in the notes window", async () => {
    // Add application stores no job id. The rule would turn this one into "Full Stack JAVA Engineer".
    const typed = "Full-Stack JAVA_Engineer";
    h.apps = [stored("applied", typed, undefined)].map(({ jobId: _none, ...row }) => row);
    await openTab("applied");
    expect(screen.queryAllByText(typed), "the tab rewrote a title the reader typed").not.toHaveLength(0);
    cleanup();
    expect(await notesWindowTitle(), "the notes window rewrote a title the reader typed").toBe(typed);
  });
});

describe("the guest demo's cards", () => {
  const row = { id: "real-1", title: RAW, company: "Fixturecorp 1", location: "Bengaluru", apply_url: "https://careers.example.invalid/1" };

  it("a sample card shows the clean title and changes nothing else on the card", () => {
    const card = toDemoCard(row);
    expect(card.title, "the sample card printed the raw title").toBe(CLEAN);
    expect({ ...card, title: "" }).toEqual({ ...toDemoCard({ ...row, title: "" }) });
  });

  it("a corpus card shows the clean title and is masked as before", () => {
    const card = toMaskedCorpusCard(row, { id: "demo-abc", score: 80 });
    expect(card.title, "the corpus card printed the raw title").toBe(CLEAN);
    expect(card).toMatchObject({ id: "demo-abc", company: "", location: "", salary: "", applyUrl: "", comp_masked: true });
    expect({ ...card, title: "" }).toEqual({ ...toMaskedCorpusCard({ ...row, title: "" }, { id: "demo-abc", score: 80 }) });
  });
});

describe("one rule for every surface", () => {
  /** What each surface prints for one stored title. */
  async function printed(raw: string): Promise<Record<string, string | null | undefined>> {
    const out: Record<string, string | null | undefined> = {
      "sample card": toDemoCard({ id: "real-1", title: raw }).title,
      "corpus card": toMaskedCorpusCard({ title: raw }, { id: "demo-abc", score: 80 }).title,
    };
    const expected = cleanJobTitle(raw);
    for (const [tab, stage] of TABS) {
      h.apps = [stored(stage, raw)];
      await openTab(tab);
      out[`${tab} tab`] = screen.queryAllByText(expected)[0]?.textContent;
      cleanup();
    }
    h.apps = [stored("applied", raw)];
    out["notes window"] = await notesWindowTitle();
    cleanup();
    return out;
  }
  const everywhere = (title: string) => ({
    "sample card": title, "corpus card": title, "saved tab": title, "liked tab": title, "applied tab": title, "notes window": title,
  });

  it("keeps every word of a title whose underscores stand between real words, and drops codes at the ends only", async () => {
    expect(await printed(INNER_RAW)).toEqual(everywhere(INNER_CLEAN));
    expect(await printed(RAW), "a local strip keeps the codes at the ends").toEqual(everywhere(CLEAN));
  });

  it("asks cleanJobTitle for the title on every surface", async () => {
    // A different answer from the rule must reach every surface. A second copy of the rule would not follow it.
    vi.mocked(cleanJobTitle).mockImplementation((raw) => `[rule] ${raw}`);
    expect(await printed(RAW), "a surface answered from its own copy of the rule").toEqual(everywhere(`[rule] ${RAW}`));
  });
});
