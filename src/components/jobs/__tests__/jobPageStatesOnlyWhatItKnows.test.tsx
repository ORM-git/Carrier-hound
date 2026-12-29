// @vitest-environment jsdom
// Owner, 27 Dec 2026: four wrong lines on the job page. Three gave a reason for a missing description that nobody had
// checked, and one put "Posted" on a job with no posting date. The first cells go through the real read of a job by id,
// because the page's own cells passed while that read dropped the reason.
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }) }));

import JobDetailView from "../JobDetailView";
import { readLiveJobById, type LiveJob } from "@/lib/jobs/service";
import { formatPostedDate } from "@/lib/jobs/formatPostedDate";
import { SETTLE_BOUND_MS } from "@/lib/jobs/feedBootstrapGate";

const NOT_IN_POSTING = "This posting didn't include a description.";
const NONE_STORED = "No description is stored for this posting.";
const NOT_LOADED = "We couldn't load this posting's description just now.";
const PLAN = "Job descriptions are part of Pro.";
const base = {
  id: "j1", title: "Nurse", company: "Fixture", location: "Leeds", salary: "", category: "health", country: "GB", type: "Full-time",
  description: "", skills: [], applyUrl: "https://boards.greenhouse.io/x/jobs/9", directSource: true, remote: false,
} as unknown as LiveJob;
const element = (job: Partial<LiveJob>, props: Partial<React.ComponentProps<typeof JobDetailView>> = {}) => (
  <JobDetailView job={{ ...base, ...job } as LiveJob} candidate={null} user={null} isPro isSaved={false} onSave={() => {}} onApply={() => {}} onBack={() => {}} {...props} />
);
const said = () => [NOT_IN_POSTING, NONE_STORED, NOT_LOADED, PLAN].filter((line) => document.body.textContent!.includes(line));

const realFetch = globalThis.fetch;
beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); globalThis.fetch = realFetch; });

describe("a Pro reader's job page, with no description text", () => {
  it.each([["unavailable", NOT_LOADED], ["empty", NONE_STORED]])("the server says %s, and the page says so", async (descriptionState, line) => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ job: { id: "j1", title: "Nurse", description: "", status: "active", descriptionState } }))) as any;
    const result = await readLiveJobById("j1", true);
    render(element(result.status === "found" ? result.job : {}));
    expect(said()).toEqual([line]);
  });

  it("while the read runs it shows that it is loading, and gives no reason", () => {
    vi.useFakeTimers();
    render(element({ lean: true }, { descriptionLoading: true }));
    expect(screen.getByTestId("detail-description-loading")).toBeTruthy();
    expect(said()).toEqual([]);
    act(() => { vi.advanceTimersByTime(SETTLE_BOUND_MS + 1); });
    expect(screen.queryByTestId("detail-description-loading"), "a read that never answers").toBeNull();
    expect(said()).toEqual([NOT_LOADED]);
  });

  // Row 470: the close names a FAILED FETCH, not only a server that declares its own read unavailable. A rejection is
  // the shape the reader meets on a bad connection. The read answers "masked" - not a found row carrying an empty
  // description - so the page has no row to make an absence claim about.
  it("a fetch that rejects is a masked read, not a row with no description", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("network down");
    }) as any;
    const result = await readLiveJobById("j-rejects", true);
    expect(result.status).toBe("masked");
  });

  it("a failed read is not a plan, and a locked page still gives no way round its lock", () => {
    render(element({ proUnlockError: { status: 500 } }, { onRetryUnlock: () => {} }));
    expect(said()).toEqual([NOT_LOADED]);
    expect(screen.queryByRole("link", { name: "the linked posting" })).toBeNull();
  });

  it("a 403 is the server's word on the plan, and a reader without Pro still sees the plan", () => {
    render(element({ proUnlockError: { status: 403 } }));
    expect(said()).toEqual([PLAN]);
    cleanup();
    render(element({}, { isPro: false, descriptionLoading: true }));
    expect(said()).toEqual([PLAN]);
  });
});

describe("the job page's date", () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

  it.each([[0.2, "4 hours ago"], [3, "3 days ago"], [45, "1 mo ago"], [400, "13 mo ago"]])("%s days: a bare age, because the date can be our first sight", (days, label) => {
    render(element({ postedAt: ago(days) }));
    expect(document.body.textContent).toContain(label);
    expect(document.body.textContent).not.toMatch(/Posted/);
  });

  it("a job with no date shows none, whatever the routes put in its place", () => {
    render(element({ postedAt: undefined, date: formatPostedDate(null) }));
    expect(document.body.textContent).not.toMatch(/Posted|·/);
  });

  it("a tracked job does not show the day the reader applied as its age", () => {
    render(element({ postedAt: undefined, date: ago(45) }));
    expect(document.body.textContent).not.toMatch(/mo ago|·/);
  });
});
