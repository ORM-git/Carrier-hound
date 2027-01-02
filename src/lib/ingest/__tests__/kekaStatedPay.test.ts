// Row 221: a Keka job stored its pay as text only, so it passed every salary floor. Its numbers are now stored for the
// filter, and the card keeps the board's own text, because the text names no pay period.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../scripts/utils/polite-fetch", async (importOriginal) => ({
  ...((await importOriginal()) as object),
  politeFetchJson: vi.fn(),
}));

import { KekaAdapter } from "../../../../scripts/adapters/keka";
import { politeFetchJson } from "../../../../scripts/utils/polite-fetch";
import { ingestNormalizationColumns } from "@/lib/jobs/ingestNormalization";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { PRO_JOB_COLUMNS } from "@/lib/jobs/proSearchSelect";
import { toDemoCard } from "@/lib/demo/demoCard";
import sample from "@/lib/demo/demoSample.generated.json";
import { applySalaryMin, salaryMinToUsdYearly } from "@/lib/salary/minFilter";
import { formatSalaryUnlessUnknown, salaryForDisplay } from "@/lib/salary/parser";

const keka = async (salaryRangeFormat?: string): Promise<any> => {
  vi.mocked(politeFetchJson).mockResolvedValueOnce([
    { id: 1, title: "Support Engineer", salaryRangeFormat, jobLocations: [{ city: "Pune", countryName: "India" }] },
  ] as any);
  const [job] = await new KekaAdapter().fetchJobs({ name: "Acme (Keka)", target: "acme", type: "keka" } as any);
  return { ...job, ...ingestNormalizationColumns(job as any) };
};

/** The feed's own floor clause, asked about one stored row. */
const passesFloor = (job: any, rupees: number): boolean => {
  const clauses: string[] = [];
  const query: any = { or: (c: string) => (clauses.push(c), query) };
  applySalaryMin(query, salaryMinToUsdYearly(rupees, "INR"), true);
  return clauses.every((c) => matchesPostgrestOr(c, job));
};

/** What each route printed before this change, word for word. */
const printedBefore = (row: any, displayCurrency?: string) =>
  formatSalaryUnlessUnknown(row.salary_min, row.salary_max, row.currency, row.salary_period, displayCurrency ? { displayCurrency } : undefined) || row.salary_text || null;

describe("row 221: the numbers serve the filter and the text keeps the display", () => {
  it.each(["INR 2,40,000.00 - 6,50,000.00", "INR 2.4L-6.5L"])("Keka stores the numbers of %s, a 12L or 20L floor removes the job, and the card still prints the text", async (text) => {
    const job = await keka(text);
    expect([job.salary_min, job.salary_max, job.currency, job.salary_period]).toEqual([240000, 650000, "INR", null]);
    expect([passesFloor(job, 1200000), passesFloor(job, 2000000)]).toEqual([false, false]);
    expect(salaryForDisplay(job)).toBe(text);
    expect(salaryForDisplay(job, { displayCurrency: "USD" })).toBe(text);
    expect(toDemoCard(job).salary).toBe(text);
  });

  it("a Keka job with no pay, unclear pay or another currency is stored and printed as before", async () => {
    for (const text of [undefined, "", "INR 20,000.00 - 30,000.00", "INR 0.00 - 0.00", "AED 4,999.00 - 5,000.00", "USD 60,000.00 - 90,000.00"]) {
      const job = await keka(text);
      expect([job.salary_min, job.salary_max, job.currency, job.salary_text], String(text)).toEqual([null, null, null, text || null]);
      expect(passesFloor(job, 2000000)).toBe(true);
      expect(salaryForDisplay(job)).toBe(text || null);
    }
  });

  it("510 real rows of the live table (the committed sample of 20 December) print the same string as before", () => {
    const rows = sample.rows as any[];
    expect(rows).toHaveLength(510);
    const differ = rows.filter((row) => toDemoCard(row).salary !== (printedBefore(row) || "") || salaryForDisplay(row) !== printedBefore(row));
    expect(differ.map((row) => row.id)).toEqual([]);
    // Every row of that sample states no pay, so it proves the "prints nothing today, prints nothing after" half only.
    expect(rows.filter((row) => salaryForDisplay(row) !== null)).toEqual([]);
  });

  it("each stored shape prints the same string as before, for every source, and the only exception is a Keka row that has numbers and text, whatever its period", () => {
    const differ = new Set<string>();
    let compared = 0;
    for (const source of ["greenhouse", "ashby", "lever", "smartrecruiters", "remotive", "breezy", "KEKA", "", null, undefined, "keka"]) {
      for (const [salary_min, salary_max] of [[null, null], [240000, 650000], [90000, null], [null, 120000], [25, 40], [0, 0]]) {
        for (const currency of ["INR", "USD", "EUR", null]) {
          for (const salary_period of ["yearly", "monthly", "hourly", null]) {
            for (const salary_text of [null, "", "INR 2.4-6.5L", "$90K+", "Competitive"]) {
              for (const displayCurrency of [undefined, "USD", "INR"]) {
                const row = { source, salary_min, salary_max, currency, salary_period, salary_text };
                compared++;
                if (salaryForDisplay(row, displayCurrency ? { displayCurrency } : undefined) !== printedBefore(row, displayCurrency)) {
                  differ.add(`${source}|numbers=${salary_min !== null || salary_max !== null}|period=${salary_period}|text=${Boolean(salary_text)}`);
                }
              }
            }
          }
        }
      }
    }
    expect(compared).toBe(15840);
    // A Keka row keeps the board's words whenever it has any, and since 27 Dec 2026 that holds for a known period
    // too: the period is stored for the salary filter, not to change what the card prints. Every other source and
    // shape still prints exactly what it printed before.
    expect([...differ].sort()).toEqual([
      "keka|numbers=true|period=hourly|text=true",
      "keka|numbers=true|period=monthly|text=true",
      "keka|numbers=true|period=null|text=true",
      "keka|numbers=true|period=yearly|text=true",
    ]);
  });

  it("the posting address alone keeps the text, so a read without the source column prints the same", async () => {
    const { source, ...job } = await keka("INR 2,40,000.00 - 6,50,000.00");
    expect(source).toBe("keka");
    expect(salaryForDisplay(job)).toBe("INR 2,40,000.00 - 6,50,000.00");
    // Another job that only links to a Keka site is not a Keka job.
    const other = { ...job, source: "remotive", apply_url: "https://acme.keka.com/careers/" };
    expect(salaryForDisplay(other)).toBe(printedBefore(other));
  });

  // Row 685, 2 Jan 2027: top10 gained a deeper pool read, and it selects salary_text and carries apply_url like the
  // other two - so its count moves from 2 to 3 and the rule it is counted for does not change.
  it("each read that prints a salary carries the source or the posting address", () => {
    expect(PRO_JOB_COLUMNS).toContain("apply_url");
    for (const [file, count] of [["src/app/api/jobs/pro/route.ts", 3], ["src/app/api/jobs/search/route.ts", 2], ["src/app/api/jobs/top10/route.ts", 3]] as const) {
      const selects = readFileSync(file, "utf8").match(/"id, [^"]*salary_text[^"]*"/g) || [];
      expect(selects.length, file).toBe(count);
      for (const select of selects) expect(select, file).toMatch(/ (source|apply_url),/);
    }
  });
});

// 27 Dec 2026: 4,328 active Keka rows held a salaryRangeFormat with salary_min and salary_max both null, because the
// adapter parsed the rendered string and threw away salaryRange - the block the string is rendered from, which carries
// the exact numbers, the currency and Keka's own period code. These cells cover the four shapes that mattered: a real
// range, Keka's empty placeholder, a lakh-scaled range that must stay null, and a non-INR currency.
describe("keka salaryRange: the block is the salary, the string is its rendering", () => {
  const kekaRange = async (salaryRange: any, salaryRangeFormat?: string): Promise<any> => {
    vi.mocked(politeFetchJson).mockResolvedValueOnce([
      { id: 2, title: "Support Engineer", salaryRange, salaryRangeFormat, jobLocations: [{ city: "Pune", countryName: "India" }] },
    ] as any);
    const [job] = await new KekaAdapter().fetchJobs({ name: "Acme (Keka)", target: "acme", type: "keka" } as any);
    return job;
  };

  it("stores the exact numbers and the stated period instead of re-reading the string", async () => {
    const job = await kekaRange(
      { minimum: 700000, maximum: 1000000, currency: "INR", salaryPeriod: 4 },
      "INR 7,00,000.00 - 10,00,000.00"
    );
    expect([job.salary_min, job.salary_max, job.currency, job.salary_period]).toEqual([700000, 1000000, "INR", "yearly"]);
    expect(job.salary_text).toBe("INR 7,00,000.00 - 10,00,000.00");
    // A known period must not switch the card to formatted numbers: the board's words win, and that is the owner's rule.
    expect(salaryForDisplay(job)).toBe("INR 7,00,000.00 - 10,00,000.00");
  });

  it("a monthly Keka range with numbers still prints the board's text", async () => {
    const job = await kekaRange({ minimum: 30000, maximum: 45000, currency: "INR", salaryPeriod: 3 }, "INR 30,000.00 - 45,000.00");
    expect([job.salary_min, job.salary_max, job.salary_period]).toEqual([30000, 45000, "monthly"]);
    expect(salaryForDisplay(job)).toBe("INR 30,000.00 - 45,000.00");
    expect(salaryForDisplay(job, { displayCurrency: "USD" })).toBe("INR 30,000.00 - 45,000.00");
  });

  it("maps every period code the column can hold and leaves the two it cannot as null", async () => {
    const codes: Array<[number, string | null]> = [[1, "hourly"], [3, "monthly"], [4, "yearly"], [0, null], [2, null]];
    for (const [salaryPeriod, expected] of codes) {
      const job = await kekaRange({ minimum: 700000, maximum: 1000000, currency: "INR", salaryPeriod });
      expect(job.salary_period, String(salaryPeriod)).toBe(expected);
      expect(job.salary_min, String(salaryPeriod)).toBe(700000);
    }
  });

  it("Keka's 0.00 - 0.00 placeholder never becomes a salary", async () => {
    const job = await kekaRange({ minimum: 0, maximum: 0, currency: "INR", salaryPeriod: 0 }, "INR 0.00 - 0.00");
    expect([job.salary_min, job.salary_max, job.salary_period]).toEqual([null, null, null]);
    expect(job.salary_text).toBe("INR 0.00 - 0.00");
    expect(salaryForDisplay(job)).toBe("INR 0.00 - 0.00");
  });

  it("a lakh-scaled range stays null rather than being read as rupees", async () => {
    const job = await kekaRange({ minimum: 8, maximum: 10, currency: "INR", salaryPeriod: 4 }, "INR 8.00 - 10.00");
    expect([job.salary_min, job.salary_max, job.salary_period]).toEqual([null, null, null]);
    expect(job.salary_text).toBe("INR 8.00 - 10.00");
    const parsedFallback = await keka("INR 8.00 - 10.00");
    expect([parsedFallback.salary_min, parsedFallback.salary_max]).toEqual([null, null]);
  });

  it("a non-INR currency is stored as stated, with its own numbers", async () => {
    const job = await kekaRange(
      { minimum: 15000, maximum: 18000, currency: "AED", salaryPeriod: 3 },
      "AED 15,000.00 - 18,000.00"
    );
    expect([job.salary_min, job.salary_max, job.currency, job.salary_period]).toEqual([15000, 18000, "AED", "monthly"]);
  });

  it("the block wins over the string when a tenant's rendering disagrees", async () => {
    const job = await kekaRange({ minimum: 800000, maximum: 1000000, currency: "INR", salaryPeriod: 4 }, "INR 8.00 - 10.00");
    expect([job.salary_min, job.salary_max]).toEqual([800000, 1000000]);
  });

  it("a tenant that sends no block keeps the old rupee-only parse and stores no period", async () => {
    const job = await keka("INR 2,40,000.00 - 6,50,000.00");
    expect([job.salary_min, job.salary_max, job.currency, job.salary_period]).toEqual([240000, 650000, "INR", null]);
    expect(salaryForDisplay(job)).toBe("INR 2,40,000.00 - 6,50,000.00");
  });
});
