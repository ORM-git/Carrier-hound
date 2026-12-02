/** Fixture tests for scripts/country-coverage-matrix.ts (row 13). Tiny synthetic inputs only: no repo data, no network. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildMatrix, main, normaliseHint, parseLiveCsv, reconcile, type Inputs } from "../../../scripts/country-coverage-matrix";

const UI = [{ code: "", name: "Worldwide" }, { code: "US", name: "United States" }, { code: "GB", name: "United Kingdom" }, { code: "FR", name: "France" }];
const DICT = ["US", "GB", "FR", "SE", "CH"];
const inputs = (over: Partial<Inputs> = {}): Inputs => ({
  registry: [
    { id: "a", company: "Acme", country_hint: "US", enabled: true },
    { id: "b", company: "acme ", country_hint: "us", enabled: true }, // same company, lowercase hint
    { id: "c", company: "Brit", country_hint: "UK", enabled: true }, // UK -> GB
    { id: "d", company: "Off", country_hint: "FR", enabled: false }, // disabled: ignored
    { id: "e", company: "Swe", country_hint: "SE", enabled: true },
    { id: "f", company: "Rem", country_hint: "remote", enabled: true },
    { id: "g", company: "Glo", country_hint: "Global", enabled: true },
    { id: "h", company: "Odd", country_hint: "EMEA", enabled: true }, // unrecognised
    { id: "i", company: "None", country_hint: "", enabled: true }, // missing
  ],
  scheduled: [{ id: "a", enabled: true }, { id: "b", enabled: false }, { id: "f" }, { id: "zzz", enabled: true }],
  candidates: [
    { job_count: 10, india_job_count: 3, remote_job_count: 2, verified_at: "2026-10-02T00:00:00Z" },
    { job_count: 5, india_job_count: 0, remote_job_count: 1, verified_at: "2026-10-01T00:00:00Z" },
  ],
  unstatedBoards: 7,
  ...over,
});

describe("normaliseHint", () => {
  it("maps ISO case, UK alias, non-country hints and blanks", () => {
    expect(normaliseHint("us")).toBe("US");
    expect(normaliseHint(" UK ")).toBe("GB");
    expect(normaliseHint("Remote")).toBe("remote");
    expect(normaliseHint("GLOBAL")).toBe("global");
    expect(normaliseHint("")).toBeNull();
    expect(normaliseHint(null)).toBeNull();
  });
});

describe("buildMatrix", () => {
  const m = buildMatrix(inputs());
  const row = (c: string) => m.rows.find((r) => r.code === c);

  it("counts enabled boards, distinct companies and the scheduled join per code", () => {
    expect(row("US")).toMatchObject({ registryBoards: 2, registryCompanies: 1, scheduledBoards: 1 }); // b's schedule is disabled
    expect(row("GB")).toMatchObject({ registryBoards: 1, registryCompanies: 1, scheduledBoards: 0 });
    expect(row("remote")).toMatchObject({ registryBoards: 1, scheduledBoards: 1 }); // enabled omitted = enabled
    expect(row("global")?.registryBoards).toBe(1);
    expect(row("FR")).toBeUndefined(); // disabled board creates no row
  });

  it("reports unstated, unrecognised and orphan entries instead of guessing", () => {
    expect(m.unrecognisedHints).toEqual({ EMEA: 1 });
    expect(m.missingHint).toBe(1);
    expect(m.scheduledWithoutRegistry).toBe(1);
    expect(m.unstatedBoards).toBe(7);
    expect(m.liveProvided).toBe(false);
    expect(m.rows.every((r) => r.live === null)).toBe(true);
  });

  it("sums only the stated discovery dimensions", () => {
    expect(m.discovery).toEqual({ boards: 2, jobCount: 15, indiaJobCount: 3, remoteJobCount: 3, boardsWithIndia: 1, verifiedFrom: "2026-10-01T00:00:00Z", verifiedTo: "2026-10-02T00:00:00Z" });
  });
});

describe("parseLiveCsv", () => {
  const H = "country_code,live_jobs,distinct_sources,distinct_companies,freshest_posted_at";
  it("parses rows, keeps NULL country and empty dates as null", () => {
    expect(parseLiveCsv(`${H}\r\nUS,40,3,9,2026-12-01T00:00:00Z\n,2,1,1,\n`)).toEqual([
      { country_code: "US", live_jobs: 40, distinct_sources: 3, distinct_companies: 9, freshest_posted_at: "2026-12-01T00:00:00Z" },
      { country_code: "NULL", live_jobs: 2, distinct_sources: 1, distinct_companies: 1, freshest_posted_at: null },
    ]);
  });
  it("rejects a wrong header and non-integer counts", () => {
    expect(() => parseLiveCsv("code,jobs\nUS,1")).toThrow(/header/);
    expect(() => parseLiveCsv(`${H}\nUS,abc,1,1,`)).toThrow(/bad count/);
    expect(() => parseLiveCsv(`${H}\nUS,-1,1,1,`)).toThrow(/bad count/);
  });
});

describe("reconcile", () => {
  it("without live data every verdict is pending; zero and missing lists come from boards", () => {
    const rec = reconcile(buildMatrix(inputs()), UI, DICT);
    expect(rec.choices.map((c) => c.inventory)).toEqual(["pending", "pending", "pending", "pending"]);
    expect(rec.choices[0].row).toMatchObject({ registryBoards: 2, scheduledBoards: 1 }); // Worldwide = remote + global
    expect(rec.choices.find((c) => c.code === "FR")?.row).toBeNull();
    expect(rec.zeroInventoryIso).toEqual(["CH", "FR"]);
    expect(rec.inventoryMissingFromUi).toEqual(["SE"]);
  });

  it("with live data: yes/no from live counts, live-only countries surface, zero is no", () => {
    const live = [
      { country_code: "US", live_jobs: 40, distinct_sources: 3, distinct_companies: 9, freshest_posted_at: "2026-12-01" },
      { country_code: "GB", live_jobs: 0, distinct_sources: 0, distinct_companies: 0, freshest_posted_at: null },
      { country_code: "CH", live_jobs: 5, distinct_sources: 1, distinct_companies: 1, freshest_posted_at: "2026-11-30" },
    ];
    const rec = reconcile(buildMatrix(inputs({ live })), UI, DICT);
    expect(Object.fromEntries(rec.choices.map((c) => [c.code || "WW", c.inventory]))).toEqual({ WW: "yes", US: "yes", GB: "no", FR: "no" });
    expect(rec.inventoryMissingFromUi).toEqual(["CH", "SE"]);
    expect(rec.zeroInventoryIso).toEqual(["FR"]); // GB has a hinted board, so it is not zero-evidence
  });
});

describe("main (end to end on a fixture root, read-only)", () => {
  it("reads the five inputs, writes only --out, and states zeros and pendings explicitly", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccm-"));
    const put = (rel: string, v: unknown) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), JSON.stringify(v)); };
    put("data/ats-company-registry.json", inputs().registry);
    put("scripts/config/companies-scheduled.json", inputs().scheduled);
    put("data/ats-candidates.json", inputs().candidates);
    put("scripts/scraper/company_seeds.json", { rate_limit: {}, layer1_public_ats: [{}, {}], layer2_enterprise_json: { workday_cxs: [{}], amazon: {} } });
    put("scripts/config/companies-phase2.json", [{}, {}, {}]);
    const before = fs.readdirSync(path.join(root, "data")).map((f) => fs.readFileSync(path.join(root, "data", f), "utf8"));
    fs.mkdirSync(path.join(root, "docs"));
    const md = main(["--out", "docs/m.md"], root);
    expect(fs.readFileSync(path.join(root, "docs/m.md"), "utf8").trim()).toBe(md.trim());
    expect(fs.readdirSync(path.join(root, "data")).map((f) => fs.readFileSync(path.join(root, "data", f), "utf8"))).toEqual(before);
    expect(md).toMatch(/\| France \| FR \| 0 \| 0 \| 0 \| pending \(no live rows in repo\) \| pending \|/);
    expect(md).toContain("company_seeds.json`, `companies-phase2.json`, which have no country field): 7"); // 2 + 1 + 1 seeds + 3 phase2
    expect(md).toContain("Unrecognised hint values: {\"EMEA\":1}");
    // With a live export: real counts, explicit 0 for a UI country absent from it, n/a for non-country hints, NULL labelled.
    fs.writeFileSync(path.join(root, "live.csv"), "country_code,live_jobs,distinct_sources,distinct_companies,freshest_posted_at\nUS,40,3,9,2026-12-01\n,6,2,2,2026-12-02\n");
    const live = main(["--live", path.join(root, "live.csv")], root);
    expect(live).toMatch(/\| United States \| US \| 2 \| 1 \| 1 \| 40 \| yes \|/);
    expect(live).toMatch(/\| France \| FR \| 0 \| 0 \| 0 \| 0 \| no \|/);
    expect(live).toMatch(/\| Worldwide \| \(none\) \| 2 \| 2 \| 1 \| 46 \| yes \|/);
    expect(live).toMatch(/\| remote \| \(non-country hint\) \| 1 \| 1 \| 1 \| n\/a/);
    expect(live).toContain("| NULL | (no country_code on the job) | 0 | 0 | 0 | 6 |");
    fs.rmSync(root, { recursive: true, force: true });
  });
});
