import { spawn } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allowedBase, format, GUEST_JOB_RULES, runPostDeployChecks } from "../../../docs/verify/post-deploy.check.mjs";

// Post-deploy kit against a local mock of the public API: a clean site passes, a leaky site FAILs (exit 1).
const guestJob = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: "Engineer", company: "Verified Employer", companyGroupId: "0123456789ab", salary: "", salary_display: null, salary_original: null,
  applyUrl: "", description: "", skills: [], matchScore: null, logoUrl: null, logo_url: null, ...extra,
});
type Site = Record<string, { status: number; body: unknown }>;
const clean = (): Site => ({
  "/api/jobs/search?page=1&pageSize=20": { status: 200, body: { jobs: [guestJob("a1"), guestJob("a2")], isPro: false } },
  "/api/jobs/search?page=2&pageSize=20": { status: 200, body: { jobs: [guestJob("b1")], isPro: false } },
  "/api/jobs/search?id=a1": { status: 200, body: { jobs: [guestJob("a1")], isPro: false } },
  "/api/jobs/recommended?pageSize=10": { status: 200, body: { jobs: [guestJob("r1")] } },
  "/api/jobs/pro?id=a1": { status: 401, body: { error: "Unauthorized" } },
  "/api/stats": { status: 200, body: { jobsToday: 120, updatedAt: "2026-12-04T00:00:00Z" } },
  "/api/radar": { status: 200, body: { cities: [{ topCompanies: [] }], worldwideRemote: { topCompanies: [] } } },
  "/jobs": { status: 200, body: "<html><script>{\"applyUrl\":\"\"}</script></html>" },
});
const LEAK = "Acme Leaked Corp";
const leaky = (): Site => {
  const s = clean();
  s["/api/jobs/search?page=1&pageSize=20"].body = { jobs: [guestJob("a1", { company: LEAK, applyUrl: "https://acme.example/apply", salary: "$150k" }), guestJob("a2", { applicantCount: "low" })], isPro: false };
  s["/api/jobs/search?page=2&pageSize=20"].body = { jobs: [guestJob("a2")], isPro: false }; // repeat across pages
  s["/api/jobs/pro?id=a1"] = { status: 200, body: { job: {} } };
  s["/api/stats"].body = { jobsToday: 1, updatedAt: "x", totalJobs: 99 };
  s["/api/radar"].body = { cities: [{ topCompanies: [LEAK] }] };
  s["/jobs"].body = `<html>{"companyDomain":"acme.example"}</html>`;
  return s;
};

let site: Site = clean();
const hits: string[] = [];
let base = "";
const server = http.createServer((req, res) => {
  hits.push(`${req.method} ${req.url}`);
  const e = site[req.url ?? ""];
  if (!e) { res.writeHead(404).end("{}"); return; }
  res.writeHead(e.status, { "content-type": typeof e.body === "string" ? "text/html" : "application/json" });
  res.end(typeof e.body === "string" ? e.body : JSON.stringify(e.body));
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const runAsync = () => new Promise<{ status: number | null; stdout: string }>((resolve) => {
  // async child: a sync spawn would block the event loop that serves the mock.
  const c = spawn(process.execPath, ["docs/verify/post-deploy.check.mjs", "--base", base]);
  let out = "";
  c.stdout.on("data", (d: Buffer) => (out += d));
  c.on("close", (status) => resolve({ status, stdout: out }));
});

describe("post-deploy kit: clean site", () => {
  it("every check PASS or SKIPPED, signed-in checks SKIPPED, GET only, within budget", async () => {
    site = clean(); hits.length = 0;
    const { results, requests } = await runPostDeployChecks({ base });
    expect(results.filter((r: { status: string }) => r.status === "FAIL")).toEqual([]);
    expect(results.filter((r: { status: string; reason: string }) => r.status === "SKIPPED" && /sign-in/.test(r.reason))).toHaveLength(5);
    expect(requests).toBeLessThanOrEqual(20);
    expect(hits.every((h) => h.startsWith("GET "))).toBe(true);
  });
  it("CLI exits 0", async () => {
    site = clean();
    const r = await runAsync();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/0 FAIL/);
  });
});

describe("post-deploy kit: leaky site must FAIL", () => {
  it("flags identity, apply URL, salary, applicant count, repeats, Pro gate, stats, radar and page leaks", async () => {
    site = leaky();
    const { results } = await runPostDeployChecks({ base });
    const failed = results.filter((r: { status: string }) => r.status === "FAIL").map((r: { name: string }) => r.name);
    for (const n of ["guest list: row 47 identity masked", "guest list: row 47 apply URL and paid text masked", "guest list: rows 9/11 guest salary masked",
      "guest list: row 86 applicant count only when stated", "row 86 (API side): no job repeats across pages 1-2", "Pro detail refuses a guest (401)",
      "stats exposes only public keys", "row 47 radar shows no real employers", "/jobs HTML has no apply URL or employer domain"]) expect(failed).toContain(n);
  });
  it("CLI exits non-zero and never prints a response value", async () => {
    site = leaky();
    const r = await runAsync();
    expect(r.status).toBe(1);
    for (const secret of [LEAK, "acme.example", "$150k"]) expect(r.stdout).not.toContain(secret);
    expect(r.stdout).toMatch(/FAIL\s+guest list: row 47 identity masked \| http:\/\/127\.0\.0\.1:\d+\/api\/jobs\/search\?page=1&pageSize=20 \| 1 of 3 jobs break it: a1/);
  });
});

describe("post-deploy kit: guard rails", () => {
  it("refuses any other site", async () => {
    expect(allowedBase("https://careermonke.com")).toBe(true);
    expect(allowedBase("http://127.0.0.1:9")).toBe(true);
    for (const b of ["https://example.com", "http://evil.test", "https://careermonke.com.evil.test", "ftp://127.0.0.1"]) expect(allowedBase(b)).toBe(false);
    await expect(runPostDeployChecks({ base: "https://example.com" })).rejects.toThrow(/refusing/);
  });
  it("a fetch error is a FAIL, not a crash or a PASS", async () => {
    const { results } = await runPostDeployChecks({ base, fetchImpl: async () => { throw new TypeError("network"); } });
    expect(results[0]).toMatchObject({ status: "FAIL", name: "guest search list returns jobs" });
  });
  it("mutation: a rule that accepts a stated-looking applicant string would be caught", () => {
    expect(GUEST_JOB_RULES["row 86 applicant count only when stated"]({ applicantCount: "low" })).toBe(true);
    expect(GUEST_JOB_RULES["row 86 applicant count only when stated"]({ applicantCount: 12 })).toBe(false);
    expect(GUEST_JOB_RULES["row 86 applicant count only when stated"]({})).toBe(false);
  });
  it("format prints status, name, url and reason only", () => {
    expect(format({ status: "PASS", name: "n", url: "u", reason: "r" })).toBe("PASS    n | u | r");
  });
});
