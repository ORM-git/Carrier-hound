import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAdapter } from "../../../../scripts/adapters";
import { fetchRawJobsRaced } from "../../../../scripts/ingest";
import { lastRequestByDomain } from "../../../../scripts/utils/polite-fetch";
import { seniorityExperienceIngestColumns } from "@/lib/jobs/seniorityExperience";

/**
 * Seven adapters skip the detail request for a posting whose body is stored. They then send no body, or the list's
 * snippet, and the ingest derived the row's columns from that: the stated years became null on an ordinary visit. The
 * real adapters run here on their own list shapes.
 */
const TITLE = "Platform Engineer";
const BODY = `You will build Python services and SQL pipelines. The role needs 3-5 years of experience. ${"We value care and calm work. ".repeat(20)}`.trim();
const SNIPPET = "Join the platform team and look after our clients around the world today.";
const GUID = "4eea2d71-4ff9-4661-9109-3a55473ca9f0";

const LISTS: Record<string, { target: string; id: string; list: string }> = {
  bamboohr: { target: "acme", id: "acme-1", list: JSON.stringify({ result: [{ id: "1", jobOpeningName: TITLE }] }) },
  paylocity: { target: GUID, id: `${GUID}-1`, list: `<script>window.pageData = ${JSON.stringify({ Jobs: [{ JobId: 1, JobTitle: TITLE, LocationName: "Austin", IsInternal: false }] })};</script>` },
  rippling: { target: "acme", id: "acme-1", list: JSON.stringify({ items: [{ id: "1", name: TITLE, locations: [{ name: "Austin, TX", countryCode: "US" }] }], page: 0, pageSize: 100, totalItems: 1, totalPages: 1 }) },
  successfactors: {
    target: "jobs.acme.example", id: "jobs-acme-example-1",
    list: `<html>Results <b>1 - 1</b> of <b>1</b><table><tr class="data-row"><td class="colTitle"><a href="/job/Austin-Platform-Engineer/1/" class="jobTitle-link">${TITLE}</a></td><td class="colLocation"><span class="jobLocation">Austin, US</span></td></tr></table></html>`,
  },
  softgarden: {
    target: "acme", id: "acme-1",
    list: `<div class="matchElement" id="job_id_1"><div class="matchValue date">26.11.26</div><div class="matchValue title"><a href="../job/1/Slug-1?l=de">${TITLE}</a></div></div>`,
  },
  careerplug: {
    target: "acme", id: "acme-1",
    list: `<div id="job_table"><a href="/jobs/1"><span class="name">${TITLE}</span><div class="job-location"><div>TX-Austin-73301</div></div></a></div>`,
  },
  oracle: {
    target: "acme.fa.oraclecloud.com:CX_1", id: "acme-cx_1-1",
    list: JSON.stringify({ items: [{ TotalJobsCount: 1, requisitionList: [{ Id: "1", Title: TITLE, PrimaryLocation: "Austin, TX, United States", ShortDescriptionStr: SNIPPET }] }] }),
  },
};

/** One visit through the ingest's own fetch step. `detail` answers a detail request; without it that request fails. */
async function visit(type: string, stored: Record<string, unknown>, detail?: string) {
  const { target, id, list } = LISTS[type];
  let details = 0;
  vi.stubGlobal("fetch", async (input: any) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { status: 200 });
    if (/RequisitionDetails|\/careers\/1\/detail|\/jobs\/Details\/|ats\/v1\/board\/acme\/jobs\/1|\/job\/|\/jobs\/1$/.test(url)) {
      details += 1;
      return detail ? new Response(detail, { status: 200 }) : new Response("", { status: 404 });
    }
    return new Response(list, { status: 200 });
  });
  const known = new Map([[id, { posted_at: "2026-12-01T00:00:00.000Z", ...stored }]]);
  const source = { id: type, name: "Acme", type, target, enabled: true } as any;
  const jobs = await fetchRawJobsRaced(getAdapter(type as any)!, source, { timeoutMs: 60_000, knownJobs: known } as any);
  expect(jobs.map((job) => job.source_job_id)).toEqual([id]);
  return { job: jobs[0], details };
}

beforeEach(() => {
  lastRequestByDomain.clear();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const statedYears = (job: Parameters<typeof seniorityExperienceIngestColumns>[0]) => {
  const { experience_years_min: min, experience_years_max: max } = seniorityExperienceIngestColumns(job);
  return [min, max];
};

describe("a posting whose body is stored keeps the years that the body states", () => {
  it.each(Object.keys(LISTS))("%s: a visit with no detail request writes the stated years and not null", async (type) => {
    const { job, details } = await visit(type, { description: BODY });
    expect(details).toBe(0);
    expect(statedYears(job)).toEqual([3, 5]);
  });

  it("the years come from a body that the adapter did fetch, also when it is shorter than the stored one", async () => {
    const fetched = `You will build Java services. The role needs at least 7 years of experience. ${"We value care and calm work. ".repeat(13)}`.trim();
    expect(fetched.length).toBeLessThan(BODY.length);
    const { job, details } = await visit("bamboohr", { description: BODY, refresh: true }, JSON.stringify({ result: { jobOpening: { description: fetched } } }));
    expect(details).toBe(1);
    expect(statedYears(job)).toEqual([7, null]);
  });

  it("the years stay when a fetched page holds only a stub", async () => {
    const { job, details } = await visit("bamboohr", { description: BODY, refresh: true }, JSON.stringify({ result: { jobOpening: { description: SNIPPET } } }));
    expect(details).toBe(1);
    expect(statedYears(job)).toEqual([3, 5]);
    // Other columns read descriptionFull first, so the stub must not stay there.
    expect(job.descriptionFull).toBeNull();
  });

  it("a stored text that is itself a stub is not given back", async () => {
    const { job } = await visit("bamboohr", { description: `${TITLE} at Acme` });
    expect(job.description).toBeNull();
  });
});
