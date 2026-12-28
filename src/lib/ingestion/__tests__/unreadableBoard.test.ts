import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AshbyAdapter } from "../../../../scripts/adapters/ashby";
import { GreenhouseAdapter } from "../../../../scripts/adapters/greenhouse";
import type { FetchContext } from "../../../../scripts/adapters/types";
import {
  __getDegradedFeaturesForTests, __setDegradedFeatureForTests, recordSourceOutcome, reportSourceRow,
} from "../../../../scripts/ingest";
import type { SourceStats } from "../../../../scripts/types";
import { lastRequestByDomain, UnreadableBodyError } from "../../../../scripts/utils/polite-fetch";
import { createRawCapture } from "../../../../scripts/utils/rawSnapshotCapture";
import { buildSourceRunEvidence, classifyFetchError } from "../sourceRunEvidence";

const now = "2026-12-28T00:00:00.000Z";
const posted = "2025-03-01T00:00:00.000Z";
const url = "https://example.org/jobs/7";
const title = "Senior Software Engineer";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  lastRequestByDomain.clear();
});

afterEach(() => {
  __setDegradedFeatureForTests("unreadable board", null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each([new GreenhouseAdapter(), new AshbyAdapter()])("$type board response", (adapter) => {
  const type = adapter.type;
  const source = { id: "acme", name: "Acme", target: "Acme", type, enabled: true } as const;

  function freshStats(): SourceStats {
    return {
      sourceId: source.id, sourceName: source.name, type,
      fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0,
    };
  }

  async function visit(body: string, contentType = "application/json", status = 200) {
    vi.stubGlobal("fetch", async (input: string) => input.endsWith("/robots.txt")
      ? new Response("User-agent: *\nAllow: /")
      : new Response(body, { status, headers: { "Content-Type": contentType } }));
    const ctx: FetchContext = { report: { pages: [], reportedTotal: null } };
    return adapter.fetchJobs(source, ctx);
  }

  it.each([
    ["HTML", "<html>Sign in</html>", "text/html"],
    ["missing jobs", '{"meta":{"total":0}}', "application/json"],
    ["non-array jobs", '{"jobs":{}}', "application/json"],
  ])("200 with %s degrades the visit with zero rows and no complete read", async (_, body, contentType) => {
    const stats = freshStats();
    const err = await visit(body, contentType).catch((error: unknown) => error);
    expect(recordSourceOutcome(stats, err)).toBe("failed");
    expect(__getDegradedFeaturesForTests().get("unreadable board")).toBe(`${type}: expected a JSON board with a jobs array`);
    expect(err).toBeInstanceOf(UnreadableBodyError);
    expect(stats.warnings).toBe(1);
    expect(reportSourceRow(stats).read_complete).toBeNull();
    const evidence = buildSourceRunEvidence({
      source: type, board: source.target, startedAt: now, finishedAt: now,
      outcome: { ok: false, ...classifyFetchError(err) },
    });
    expect(evidence.mappedJobs).toBe(0);
    expect(evidence.pages[0].jobsReturned).toBe(0);
    expect(evidence.completeness).toEqual({ complete: false, reason: "page_error" });
  });

  it("keeps HTTP failures distinct from an unreadable 200", async () => {
    const err = await visit("Gone", "text/html", 404).catch((error: unknown) => error);
    expect(err).toMatchObject({ httpStatus: 404 });
    expect(recordSourceOutcome(freshStats(), err)).toBe("failed");
    expect(__getDegradedFeaturesForTests().size).toBe(0);
  });

  it("still captures the original bytes when the JSON parser rejects HTML", async () => {
    const capture = createRawCapture();
    const html = "<html>Sign in</html>";
    await expect(capture.run(() => visit(html, "text/html"))).rejects.toThrow(UnreadableBodyError);
    expect(capture.captured).toHaveLength(1);
    expect(capture.captured[0].body).toEqual(new TextEncoder().encode(html));
  });

  it("accepts an empty jobs array", async () => {
    await expect(visit('{"jobs":[]}')).resolves.toStrictEqual([]);
    expect(__getDegradedFeaturesForTests().size).toBe(0);
  });

  it("preserves every field of a valid posting", async () => {
    const job = type === "greenhouse"
      ? { id: 7, title, absolute_url: url, location: { name: "Austin, TX" }, content: "<p>Build tools.</p>", first_published: posted }
      : { id: "7", title, jobUrl: url, location: "Austin, TX", workplaceType: "Hybrid", descriptionPlain: "Build tools.", publishedAt: posted };
    const rows = await visit(JSON.stringify({ jobs: [job], meta: { total: 1 } }));
    expect(__getDegradedFeaturesForTests().size).toBe(0);
    expect(rows).toStrictEqual([{
      source: type, source_type: "ats", source_job_id: "acme-7", title, company: "Acme", company_slug: "acme",
      location: "Austin, TX", country_code: "US", remote: false, remote_eligibility: "unknown",
      seniority: "senior", description: "Build tools.", descriptionFull: "Build tools.", apply_url: url,
      salary_text: null, salary_min: null, salary_max: null, currency: undefined, salary_period: undefined,
      salary_period_stated: false, category: "engineering", posted_at: posted, discovered_at: now,
      last_seen_at: now, verified: true, verified_at: now, is_active: true,
      ...(type === "greenhouse"
        ? { remote_scope: "onsite", job_type: "job", source_url: "https://boards.greenhouse.io/acme" }
        : { remote_scope: "hybrid", job_type: null, source_url: url, locations: ["Austin, TX"], category_source: "rules" }),
    }]);
  });
});
