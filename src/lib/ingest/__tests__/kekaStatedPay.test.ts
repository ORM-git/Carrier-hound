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

  it("each stored shape prints the same string as before, for every source, and the only exception is a Keka row with numbers", () => {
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
    expect([...differ]).toEqual(["keka|numbers=true|period=null|text=true"]);
  });

  it("the posting address alone keeps the text, so a read without the source column prints the same", async () => {
    const { source, ...job } = await keka("INR 2,40,000.00 - 6,50,000.00");
    expect(source).toBe("keka");
    expect(salaryForDisplay(job)).toBe("INR 2,40,000.00 - 6,50,000.00");
    // Another job that only links to a Keka site is not a Keka job.
    const other = { ...job, source: "remotive", apply_url: "https://acme.keka.com/careers/" };
    expect(salaryForDisplay(other)).toBe(printedBefore(other));
  });

  it("each read that prints a salary carries the source or the posting address", () => {
    expect(PRO_JOB_COLUMNS).toContain("apply_url");
    for (const [file, count] of [["src/app/api/jobs/pro/route.ts", 3], ["src/app/api/jobs/search/route.ts", 2], ["src/app/api/jobs/top10/route.ts", 2]] as const) {
      const selects = readFileSync(file, "utf8").match(/"id, [^"]*salary_text[^"]*"/g) || [];
      expect(selects.length, file).toBe(count);
      for (const select of selects) expect(select, file).toMatch(/ (source|apply_url),/);
    }
  });
});
