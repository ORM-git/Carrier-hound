// Owner 10 Dec: one job, one shape. These are the values the feed sends, pinned on a row that would expose
// every drift the two copies had: an HTML salary_display, an empty posted_at with a first_seen_at, and a
// javascript: apply_url. Editing the shared mapper in a way that drops a strip or the sanitizer fails here.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { proWireFields } from "../proWireFields";
import { formatPostedDate } from "../formatPostedDate";

const row = {
  posted_at: null,
  first_seen_at: "2026-12-01T10:00:00Z",
  salary_display: "<b>$120,000</b> a year",
  salary_text: "$120,000 a year",
  salary_min: 120000,
  salary_max: null,
  currency: "USD",
  salary_period: "year",
  apply_url: "javascript:alert(1)",
  remote: true,
  remote_scope: "worldwide",
  remote_eligibility: null,
  job_type: "full_time",
  logo_url: null,
  company_id: "co-1",
  companies: { logo_url: "https://cdn.example/logo.png", domain: "example.com" },
};

describe("pro payload camelCase keys match the feed", () => {
  it("carries the feed's value for every key, including the three that drifted", () => {
    const w = proWireFields(row, { displaySalary: null, isInactive: false });
    expect(w.postedAt).toBe("2026-12-01T10:00:00Z");
    expect(w.date).toBe(formatPostedDate("2026-12-01T10:00:00Z"));
    expect(w.salary).toBe("$120,000 a year");
    expect(w.applyUrl).toBe("");
    expect(w).toMatchObject({
      firstSeenAt: "2026-12-01T10:00:00Z",
      remoteScope: "worldwide",
      type: "full_time",
      remote: true,
      logoUrl: "https://cdn.example/logo.png",
      companyLogoUrl: "https://cdn.example/logo.png",
      companyDomain: "example.com",
      companyId: "co-1",
    });
    expect(Object.keys(w).sort()).toEqual([
      "applyUrl", "companyDomain", "companyId", "companyLogoUrl", "date", "firstSeenAt", "logoUrl",
      "postedAt", "remote", "remoteEligibility", "remoteScope", "salary", "type",
    ]);
  });

  it("falls back to created_at when the row has neither posted_at nor first_seen_at", () => {
    const w = proWireFields({ ...row, first_seen_at: null, created_at: "2026-11-20T09:00:00Z" }, {});
    expect(w.postedAt).toBe("2026-11-20T09:00:00Z");
    expect(w.date).toBe(formatPostedDate("2026-11-20T09:00:00Z"));
  });

  it("every wire site spreads the mapper instead of re-inlining the expressions", () => {
    // The drift this guards: a call site goes back to its own copy and the two shapes diverge a third time.
    const sites = ["src/app/api/jobs/pro/route.ts", "src/app/api/jobs/recommended/route.ts", "src/lib/jobs/service.ts"];
    for (const rel of sites) {
      const src = readFileSync(new URL(`../../../../${rel}`, import.meta.url), "utf8");
      expect(src, rel).toContain("proWireFields(");
    }
    const pro = readFileSync(new URL("../../../../src/app/api/jobs/pro/route.ts", import.meta.url), "utf8");
    expect(pro).not.toContain("date: formatPostedDate(row.posted_at");
    // Exactly one spread in the feed: the Pro branch. The masked branch keeps its own zeros (no apply URL, no
    // salary for a guest), so spreading the unlocked mapper there would leak paid fields.
    const feed = readFileSync(new URL("../../../../src/app/api/jobs/recommended/route.ts", import.meta.url), "utf8");
    expect(feed.match(/proWireFields\(/g)?.length).toBe(1);
  });

  it("a closed job carries no apply URL at all", () => {
    expect(proWireFields({ ...row, apply_url: "https://example.com/apply" }, { isInactive: true }).applyUrl).toBe("");
  });
});
