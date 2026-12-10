// Owner 10 Dec: one job, one shape. These are the values the feed sends, pinned on a row that would expose
// every drift the two copies had: an HTML salary_display, an empty posted_at with a first_seen_at, and a
// javascript: apply_url. Editing the shared mapper in a way that drops a strip or the sanitizer fails here.
import { describe, expect, it } from "vitest";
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

  it("a closed job carries no apply URL at all", () => {
    expect(proWireFields({ ...row, apply_url: "https://example.com/apply" }, { isInactive: true }).applyUrl).toBe("");
  });
});
