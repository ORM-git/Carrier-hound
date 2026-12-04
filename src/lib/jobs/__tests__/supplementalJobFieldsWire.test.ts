import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getFlagDefinition } from "@/lib/flags/flags";
import { SUPPLEMENTAL_FLAG, structuredFromStoredColumns, supplementalFieldsFromRow, supplementalIngestColumns, withStoredSupplementalFields, withSupplementalFields } from "../supplementalJobFieldsWire";

const ON = { [SUPPLEMENTAL_FLAG]: "true" };
const STATED = [
  "We build payments infrastructure.",
  "Benefits:",
  "- Health insurance for you and family",
  "- 30 days paid leave",
  "",
  "Why join us?",
  "- Small team, large ownership",
  "- Remote-first culture",
].join("\n");
const job = (description: string | null, extra: Record<string, unknown> = {}) => ({ id: "job-1", title: "Engineer", company: "Acme", description, ...extra });

describe("row 84 wire: flag", () => {
  it("is registered OFF by default with the strict rule", () => {
    expect(getFlagDefinition(SUPPLEMENTAL_FLAG)).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
  });

  it("OFF returns the same object and byte-identical JSON (unset, empty, 'TRUE', '1')", () => {
    for (const env of [{}, { [SUPPLEMENTAL_FLAG]: "" }, { [SUPPLEMENTAL_FLAG]: "TRUE" }, { [SUPPLEMENTAL_FLAG]: "1" }]) {
      const j = job(STATED);
      const before = JSON.stringify(j);
      const out = withSupplementalFields(j, env);
      expect(out).toBe(j);
      expect(JSON.stringify(out)).toBe(before);
      expect(out).not.toHaveProperty("supplemental");
    }
  });

  it("ON adds only `supplemental`; every other key is unchanged", () => {
    const j = job(STATED);
    const out = withSupplementalFields(j, ON) as Record<string, unknown>;
    const { supplemental, ...rest } = out;
    expect(rest).toEqual(j);
    expect(supplemental).toBeDefined();
  });
});

describe("row 84 wire: stated, absent, ambiguous", () => {
  it("stated: benefits and why-join come from explicit headings only", () => {
    const s = supplementalFieldsFromRow(job(STATED));
    expect(s.benefits).toEqual({ value: ["Health insurance for you and family", "30 days paid leave"], reason: null });
    expect(s.whyJoin).toEqual({ value: ["Small team, large ownership", "Remote-first culture"], reason: null });
  });

  it("absent: every field is null with a reason (recruiter/easy-apply have no structured source)", () => {
    for (const d of [null, "", "We are hiring an engineer. Apply now."]) {
      const s = supplementalFieldsFromRow(job(d));
      for (const f of [s.benefits, s.whyJoin, s.recruiter, s.easyApply]) {
        expect(f.value).toBeNull();
        expect(f.reason).toMatch(/\S/);
      }
    }
  });

  it("ambiguous prose is never lifted: benefits mentioned in a sentence, recruiter name in text, 'easy apply' words", () => {
    const d = "We offer great benefits and health insurance. Contact our recruiter Priya Shah. Easy apply in one click! Why join us? Because we are great.";
    const s = supplementalFieldsFromRow(job(d, { apply_url: "https://www.linkedin.com/jobs/easy-apply/1" }));
    expect(s.benefits.value).toBeNull();
    expect(s.whyJoin.value).toBeNull();
    expect(s.recruiter.value).toBeNull();
    expect(s.easyApply.value).toBeNull();
  });

  it("two benefits headings with different lists are conflicting: null, none chosen", () => {
    const d = "Benefits:\n- A\n\nWhy join us?\n- X\n\nIntro text\n\nWhy work with us\n- Y";
    const s = supplementalFieldsFromRow(job(d));
    expect(s.whyJoin).toEqual({ value: null, reason: expect.stringContaining("differ") });
  });
});

describe("row 84 wire: mutation tests against fabricated defaults", () => {
  // Each mutant is a plausible lazy default; the real wire must disagree with it on an absent-data row.
  const absent = supplementalFieldsFromRow(job("Join us. Apply today."));
  const mutants: Array<[string, (s: typeof absent) => unknown]> = [
    ["easyApply defaults to false", (s) => s.easyApply.value === false],
    ["easyApply defaults to true", (s) => s.easyApply.value === true],
    ["benefits defaults to []", (s) => Array.isArray(s.benefits.value) && s.benefits.value.length === 0],
    ["recruiter defaults to company", (s) => s.recruiter.value === "Acme"],
    ["whyJoin defaults to ''", (s) => (s.whyJoin.value as unknown) === ""],
    ["reason dropped", (s) => s.benefits.reason === null],
  ];
  for (const [name, fabricated] of mutants) {
    it(`kills mutant: ${name}`, () => expect(fabricated(absent)).toBe(false));
  }
});

describe("row 84 wire: call sites", () => {
  it("the Pro detail route passes its single-job response through withStoredSupplementalFields", () => {
    const src = readFileSync("src/app/api/jobs/pro/route.ts", "utf8");
    expect(src).toContain("NextResponse.json({ job: await withStoredSupplementalFields(formattedJob, supabaseAdmin as never), isPro: true })");
  });
  it("the client keeps `supplemental` only when the server sent it (OFF adds no key)", () => {
    const src = readFileSync("src/lib/jobs/service.ts", "utf8");
    expect(src).toContain("...(job.supplemental ? { supplemental: job.supplemental as SupplementalJobFieldsWire } : {})");
  });
});

// Stored columns (20261204g). A fake client records whether it was queried and returns a canned row or error.
function fakeClient(result: { data?: unknown; error?: unknown; throws?: boolean }) {
  const calls: string[] = [];
  const client = {
    from: (t: string) => ({
      select: (cols: string) => ({
        eq: (_c: string, id: unknown) => ({
          maybeSingle: async () => {
            calls.push(`${t}:${cols}:${String(id)}`);
            if (result.throws) throw new Error("network");
            return { data: result.data ?? null, error: result.error ?? null };
          },
        }),
      }),
    }),
  };
  return { client: client as never, calls };
}

describe("row 84 stored columns: Pro detail read", () => {
  it("OFF: no query, same object, byte-identical (unset, '', 'TRUE', '1')", async () => {
    for (const env of [{}, { [SUPPLEMENTAL_FLAG]: "" }, { [SUPPLEMENTAL_FLAG]: "TRUE" }, { [SUPPLEMENTAL_FLAG]: "1" }]) {
      const { client, calls } = fakeClient({ data: { recruiter: "Priya Shah", easy_apply: true } });
      const j = job(STATED);
      const before = JSON.stringify(j);
      const out = await withStoredSupplementalFields(j, client, env);
      expect(out).toBe(j);
      expect(JSON.stringify(out)).toBe(before);
      expect(calls).toEqual([]);
    }
  });

  it("structured field present: recruiter and easyApply come from the stored columns only", async () => {
    const { client, calls } = fakeClient({ data: { recruiter: "Priya Shah", easy_apply: false } });
    const out = (await withStoredSupplementalFields(job(STATED), client, ON)) as unknown as { supplemental: ReturnType<typeof supplementalFieldsFromRow> };
    expect(calls).toEqual(["jobs:recruiter, easy_apply:job-1"]);
    expect(out.supplemental.recruiter).toEqual({ value: "Priya Shah", reason: null });
    expect(out.supplemental.easyApply).toEqual({ value: false, reason: null });
  });

  it("structured field absent (null columns, no row, column missing, throw): null with a reason", async () => {
    for (const r of [{ data: { recruiter: null, easy_apply: null } }, { data: null }, { error: { code: "42703" } }, { throws: true }]) {
      const { client } = fakeClient(r);
      const out = (await withStoredSupplementalFields(job(STATED), client, ON)) as unknown as { supplemental: ReturnType<typeof supplementalFieldsFromRow> };
      expect(out.supplemental.recruiter.value).toBeNull();
      expect(out.supplemental.recruiter.reason).toMatch(/structured recruiter/);
      expect(out.supplemental.easyApply.value).toBeNull();
      expect(out.supplemental.easyApply.reason).toMatch(/structured easy-apply/);
    }
  });

  it("structured value conflicting with prose: the structured column wins, prose is never evidence", async () => {
    const prose = "Easy apply in one click! Contact our recruiter Rahul Mehta.";
    const { client } = fakeClient({ data: { recruiter: "Priya Shah", easy_apply: false } });
    const out = (await withStoredSupplementalFields(job(prose), client, ON)) as unknown as { supplemental: ReturnType<typeof supplementalFieldsFromRow> };
    expect(out.supplemental.recruiter.value).toBe("Priya Shah");
    expect(out.supplemental.easyApply.value).toBe(false);
  });

  it("wrong-typed stored values are not coerced: 'true' string and blank recruiter are absent", () => {
    expect(structuredFromStoredColumns({ recruiter: "  ", easy_apply: "true" })).toEqual([]);
    expect(structuredFromStoredColumns(null)).toEqual([]);
  });
});

describe("row 84 stored columns: ingestion write", () => {
  it("OFF ('', unset, 'TRUE', '1'): adds no keys, so the upsert payload is unchanged", () => {
    for (const f of [undefined, "", "TRUE", "1"]) expect(supplementalIngestColumns({ recruiter: "Priya", easy_apply: true }, f)).toEqual({});
  });
  it("ON: writes exactly the adapter's structured values", () => {
    expect(supplementalIngestColumns({ recruiter: "Priya Shah", easy_apply: true }, "true")).toEqual({ recruiter: "Priya Shah", easy_apply: true });
  });
  it("ON, adapter mapped nothing (Lever/Ashby today): both null, never a default", () => {
    expect(supplementalIngestColumns({}, "true")).toEqual({ recruiter: null, easy_apply: null });
  });
  // Mutants: plausible fabricated defaults at ingestion must disagree with the real output on an unmapped job.
  const unmapped = supplementalIngestColumns({}, "true");
  for (const [name, fabricated] of [
    ["easy_apply defaults to false", (c: typeof unmapped) => c.easy_apply === false],
    ["easy_apply defaults to true", (c: typeof unmapped) => c.easy_apply === true],
    ["recruiter defaults to ''", (c: typeof unmapped) => c.recruiter === ""],
  ] as const) {
    it(`kills mutant: ${name}`, () => expect(fabricated(unmapped)).toBe(false));
  }
  it("ingest.ts probes the columns only with the flag on and writes via the helper", () => {
    const src = readFileSync("scripts/ingest.ts", "utf8");
    expect(src).toContain("if (process.env[SUPPLEMENTAL_FLAG] === 'true') {");
    expect(src).toContain("if (hasSupplementalColumns) Object.assign(row, supplementalIngestColumns(j as never, process.env[SUPPLEMENTAL_FLAG]));");
  });
});
