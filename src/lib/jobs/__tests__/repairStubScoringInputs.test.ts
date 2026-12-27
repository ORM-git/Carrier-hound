import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { repairStubScoringInputs } from "../../../../scripts/repair-stub-scoring-inputs";
import { deriveScoringInputs } from "../scoringInputs";

/**
 * Row 475's repair, against a stand-in for the database: the real client builds the requests, and none leaves the
 * process. The long bodies ask for Python, SQL and 5 years. The stub asks for Kubernetes and states no years.
 */
const pad = (text: string, length: number) => `${text} ${"We value care and calm work. ".repeat(120)}`.slice(0, length - 1) + ".";
const LONG = pad("You need at least 5 years of experience with Python and SQL.", 1400);
const STUB = { v: 2, skills: ["Kubernetes"], requiredYearsMin: null, from: 83 };
type Row = Record<string, any>;

const row = (id: string, body: string | null, scoring_inputs: unknown, over: Row = {}): Row => ({
  id, body, scoring_inputs, source: "oracle", title: "Platform Engineer", company: "Acme", category: "engineering",
  skills: ["Kubernetes"], top_keywords: ["Kubernetes"], is_active: true, status: "active", ...over,
});
const rightValue = (body: string) => deriveScoringInputs({ title: "Platform Engineer", description: body, skills: [], category: "engineering" });

/** The write set, in the order of the ids. "c" is exactly twice the recorded length, "d" is exactly 200 longer. */
const REPAIRED = ["a-oracle", "b-icims", "c-doubled", "d-grew-200"];
/** Set B: one character short of each edge, and a small edit. Reported, and never written. */
const REPORTED_ONLY = ["e-one-short-of-double", "f-grew-199", "g-small-edit"];
const LIMIT = REPAIRED.length;

function fixture(): Row[] {
  return [
    row("a-oracle", LONG, STUB),
    row("b-icims", LONG, { ...rightValue(LONG), from: 120 }, { source: "icims" }),
    row("c-doubled", LONG, { ...STUB, from: 700 }),
    row("d-grew-200", pad("You need SQL.", 300), { ...STUB, from: 100 }),
    row("e-one-short-of-double", LONG, { ...STUB, from: 701 }),
    row("f-grew-199", pad("You need SQL.", 299), { ...STUB, from: 100 }),
    row("g-small-edit", LONG, { ...rightValue(LONG), from: 1350 }),
    row("h-silent-body", pad("We are a team.", 900), STUB, { title: "Associate" }),
    row("i-only-a-stub", pad("You need SQL.", 83), STUB),
    row("j-no-body", null, STUB),
    row("k-inactive", LONG, STUB, { is_active: false, status: "expired" }),
    row("l-no-length", LONG, { v: 2, skills: ["Kubernetes"], requiredYearsMin: null }),
    row("m-no-value", LONG, null),
    row("n-over-the-store-limit", LONG, { ...STUB, from: 1500 }),
    row("o-under-60", pad("You need SQL.", 50), { ...STUB, from: 20 }),
  ];
}

let table: Row[];
let patches: number;
let beforePatch: (id: string) => void;
let recordPath: string;
let dir: string;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
async function database(input: any, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
  const query = url.searchParams;
  const eq = (name: string) => query.get(name)?.replace(/^eq\./, "");
  if (init?.method === "PATCH") {
    const id = eq("id")!;
    beforePatch(id);
    patches += 1;
    const held = table.find((r) => r.id === id && JSON.stringify(r.scoring_inputs) === JSON.stringify(JSON.parse(eq("scoring_inputs")!)));
    if (held) Object.assign(held, JSON.parse(String(init.body)));
    return json(held ? [{ id }] : []);
  }
  const ids = (name: string) => query.get(name)?.match(/^in\.\((.*)\)$/)?.[1].split(",");
  if (url.pathname.endsWith("/job_descriptions")) {
    return json(table.filter((r) => ids("job_id")!.includes(r.id) && r.body !== null).map((r) => ({ job_id: r.id, description_text: r.body })));
  }
  expect(query.get("scoring_inputs")).toBe("not.is.null");
  const after = query.get("id")?.replace(/^gt\./, "") ?? "";
  const sources = ids("source");
  const live = table.filter((r) => String(r.is_active) === eq("is_active") && r.status === eq("status") && r.scoring_inputs !== null && r.id > after && (!sources || sources.includes(r.source)));
  return json(live.sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, Number(query.get("limit"))).map(({ body: _body, ...rest }) => rest));
}

async function run(options: { write?: boolean; limit?: number; sources?: string[] } = {}) {
  const lines: string[] = [];
  const client = createClient("http://db.example", "synthetic-not-a-key", { auth: { persistSession: false }, global: { fetch: database as typeof fetch } });
  const report = await repairStubScoringInputs(client, { ...options, recordPath, log: (line) => lines.push(line) });
  return { report, output: lines.join("\n") };
}
const records = () => fs.readFileSync(recordPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const byId = (id: string) => table.find((r) => r.id === id)!;

beforeEach(() => {
  table = fixture();
  patches = 0;
  beforePatch = () => {};
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cm-repair-"));
  recordPath = path.join(dir, "record.jsonl");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("the repair of scoring values that came from a shorter text", () => {
  it("records the stored body's length on each repaired row", async () => {
    await run({ write: true, limit: LIMIT });
    expect(REPAIRED.map((id) => byId(id).scoring_inputs.from)).toEqual(REPAIRED.map((id) => byId(id).body.trim().length));
  });

  it("writes the stored body's skills and years, and none of the stub's", async () => {
    await run({ write: true, limit: LIMIT });
    expect(REPAIRED.map((id) => byId(id).scoring_inputs)).toEqual(REPAIRED.map((id) => rightValue(byId(id).body)));
    expect(rightValue(LONG)).toMatchObject({ skills: expect.arrayContaining(["Python", "SQL"]), requiredYearsMin: 5 });
    expect(JSON.stringify(REPAIRED.map((id) => byId(id).scoring_inputs))).not.toContain("Kubernetes");
  });

  it("touches nothing outside the write set, byte for byte", async () => {
    await run({ write: true, limit: LIMIT });
    const rest = (rows: Row[]) => JSON.stringify(rows.map((r) => (REPAIRED.includes(r.id) ? { ...r, scoring_inputs: "-" } : r)));
    expect(rest(table)).toBe(rest(fixture()));
    expect(patches).toBe(LIMIT);
  });

  it("leaves set B as it is, down to one character short of each edge", async () => {
    await run({ write: true, limit: LIMIT });
    const inSetB = (rows: Row[]) => JSON.stringify(rows.filter((r) => REPORTED_ONLY.includes(r.id)));
    expect(inSetB(table)).toBe(inSetB(fixture()));
    expect(byId("c-doubled").scoring_inputs.from).toBe(1400);
    expect(byId("d-grew-200").scoring_inputs.from).toBe(300);
  });

  it("reports both sets and the difference between them, and writes nothing by default", async () => {
    const { report, output } = await run();
    expect(report.sets["A without B"]).toMatchObject({ rows: 5, bySource: { oracle: 4, icims: 1 }, skillsChange: 3, yearsChange: 2, eitherChanges: 3, onlyLengthChanges: 1, statesNothing: 1 });
    expect(report.sets.B).toMatchObject({ rows: 3, bySource: { oracle: 3 }, skillsChange: 2, yearsChange: 1, eitherChanges: 2, onlyLengthChanges: 1, statesNothing: 0 });
    expect(report.sets.A).toMatchObject({ rows: 8, bySource: { oracle: 7, icims: 1 }, skillsChange: 5, yearsChange: 3, eitherChanges: 5, onlyLengthChanges: 2, statesNothing: 1 });
    expect(report).toMatchObject({ onlyAStubStored: 3, noLength: 1, written: 0 });
    expect(output).toContain("set A: 8 rows, 553 fewer than the earlier count of 561");
    expect(output).toContain("set B: 3 rows, 558 fewer than the earlier count of 561");
    expect(output).toContain("nothing is written");
    expect(patches).toBe(0);
    expect(table).toEqual(fixture());
  });

  it("counts the rows whose stored skills and keywords also differ, and does not write them", async () => {
    byId("b-icims").skills = rightValue(LONG).skills;
    const { report } = await run({ write: true, limit: LIMIT });
    expect(report.sets.A).toMatchObject({ storedSkillsDiffer: 7, storedKeywordsDiffer: 8 });
    expect(byId(REPAIRED[0])).toMatchObject({ skills: ["Kubernetes"], top_keywords: ["Kubernetes"] });
  });

  it("records the value before and after for each row, and names each row that it leaves alone", async () => {
    await run({ write: true, limit: LIMIT });
    const lines = records();
    const [first] = REPAIRED;
    const was = fixture().find((r) => r.id === first)!.scoring_inputs;
    expect(lines.find((l) => l.group === "repair" && l.id === first)).toMatchObject({ set: "A without B", before: was, after: rightValue(byId(first).body) });
    expect(lines.filter((l) => l.group === "written").map((l) => l.id)).toEqual(REPAIRED);
    expect(lines.filter((l) => l.group === "reported only").map((l) => l.id)).toEqual(REPORTED_ONLY);
    expect(lines.filter((l) => l.group === "the stored body states nothing").map((l) => l.id)).toEqual(["h-silent-body"]);
    expect(lines.filter((l) => l.group === "only a stub is stored").map((l) => l.id)).toEqual(["i-only-a-stub", "j-no-body", "o-under-60"]);
  });

  it("keeps the record when it stops halfway", async () => {
    beforePatch = (id) => { if (id === REPAIRED[1]) throw new Error("connection lost"); };
    await expect(run({ write: true, limit: LIMIT })).rejects.toThrow(/after 1 rows/);
    expect(records().filter((l) => l.group === "written").map((l) => l.id)).toEqual([REPAIRED[0]]);
    expect(records().filter((l) => l.group === "repair").map((l) => l.id)).toEqual(REPAIRED);
  });

  it("changes nothing on a second run, and says so", async () => {
    await run({ write: true, limit: LIMIT });
    const first = JSON.stringify(table);
    patches = 0;
    const { report, output } = await run({ write: true, limit: LIMIT });
    expect(report.written).toBe(0);
    expect(output).toContain("Nothing to repair.");
    expect(patches).toBe(0);
    expect(JSON.stringify(table)).toBe(first);
  });

  it("does not write over a value that a visit changed meanwhile", async () => {
    const [first] = REPAIRED;
    const fresh = { ...rightValue(LONG), skills: ["Go"] };
    beforePatch = (id) => { if (id === first) byId(id).scoring_inputs = fresh; };
    const { report } = await run({ write: true, limit: LIMIT });
    expect(report).toMatchObject({ written: LIMIT - 1, movedMeanwhile: 1 });
    expect(byId(first).scoring_inputs).toEqual(fresh);
  });

  it("writes nothing without a limit, or when more rows can be repaired than the limit", async () => {
    await expect(run({ write: true })).rejects.toThrow(/--limit/);
    await expect(run({ write: true, limit: LIMIT - 1 })).rejects.toThrow(/Nothing was written/);
    expect(patches).toBe(0);
  });

  it("refuses a limit LARGER than the count the report gave, not only a smaller one", async () => {
    // The reviewer's defect: as a ceiling, a limit above the reported count let a population that grew
    // between the report and the write through silently. --limit is the count a person read, so a
    // number that does not match it is an error whichever way it is wrong.
    await expect(run({ write: true, limit: LIMIT + 1 })).rejects.toThrow(/must be the count the report gave, exactly/);
    expect(patches).toBe(0);
  });

  it("reads past the first page, and only the named sources when it is given some", async () => {
    table = [...Array.from({ length: 1000 }, (_, i) => row(`0-${String(i).padStart(4, "0")}`, LONG, rightValue(LONG))), row("y-icims", LONG, STUB, { source: "icims" }), row("z-last", LONG, STUB)];
    expect((await run()).report.sets.A.rows).toBe(2);
    expect((await run({ sources: ["icims"] })).report.sets.A.bySource).toEqual({ icims: 1 });
  });
});
