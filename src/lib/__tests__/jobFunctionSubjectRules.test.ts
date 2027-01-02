// Row 377: the role word ("engineer", "designer") put a title in Software or in UI/UX Design, or the title got nothing at all.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import taxonomy from "../../../data/jobright-job-function-taxonomy.json";
import { run, undo } from "../../../scripts/apply-job-function-subject-rules";
import { decideJobFunction, filterRoleWordOnly, isRoleWordOnly, SUBJECT_RULES } from "../../../scripts/job-function-word-categories.mjs";
import { unplacedJobCounts } from "../cache/jobFunctionFacetSnapshot";

const SOFTWARE = "Software/Internet/AI";
const DESIGN = "Creative & Design";
const FIRE = ["Real Estate/Architecture", "Construction"];
const place = (title: string, current: string | null) => {
  const { category, section } = decideJobFunction(title.toLowerCase(), current);
  return [category, section];
};

describe("the subject of the title decides, not the role word", () => {
  it.each([
    ["Fire Protection Design Engineer", SOFTWARE, FIRE],
    ["Fire Alarm & Fire Protection Designer", DESIGN, FIRE],
    ["Fire Alarm & Fire Protection Design Engineer", SOFTWARE, FIRE],
    ["Engineer, Fire Protection", SOFTWARE, FIRE],
    ["Electrical Designer", DESIGN, ["Electrical Engineering", "Electrical & Automation"]],
  ])("a wrong subject: %s", (title, current, want) => expect(place(title, current)).toEqual(want));

  it.each([
    ["Prototypes Engineer", ["Production/Manufacturing", "Mechanical Design & Manufacturing"]],
    ["HIL Engineer - Huracan Rocket Engine", ["Electrical Engineering", "Testing"]],
    ["Fire Protection Design Engineer", FIRE],
  ])("no answer at all: %s", (title, want) => expect(place(title, null)).toEqual(want));

  it.each([
    ["Medical Director", "Healthcare"],
    ["UX Designer - Construction", DESIGN],
    ["Interior Designer, Construction", DESIGN],
    ["Product Designer", DESIGN],
    ["Software Engineer, Fire Alarm Systems", SOFTWARE],
    ["Payments Engineer (Aerospace)", SOFTWARE],
    ["Beekeeping Engineer", null],
    ["Fire Protection Engineer", "Energy/Environmental"],
  ])("leaves %s where it is", (title, current) => expect(decideJobFunction(title.toLowerCase(), current)).toEqual({ category: current, section: null, rule: "unchanged" }));

  it.each([
    ["Fire Alarm Sales Engineer", ["Sales", null]],
    ["Recruiter - Mechanical Engineer", ["Human Resource/Administrative/Legal", null]],
  ])("another job that names an engineer: %s", (title, want) => expect(place(title, null)).toEqual(want));

  it("gives only a section that the filter sheet has", () => {
    const tree = taxonomy.taxonomy as Record<string, Record<string, string[]>>;
    expect(SUBJECT_RULES.filter((r) => !tree[r.to]?.[r.section])).toEqual([]);
  });
});

it("counts the jobs that the snapshot leaves out", () => {
  expect(unplacedJobCounts([
    { category: SOFTWARE, section: "Backend Engineering", pill: null, jobs: "10" },
    { category: SOFTWARE, section: null, pill: null, jobs: 4 },
    { category: null, section: null, pill: null, jobs: 7 },
  ])).toEqual({ total: 21, noCategory: 7, noSection: 4 });
});

describe("the repair", () => {
  let pg: PGlite;
  const log = path.join(os.tmpdir(), `row-377-${process.pid}.jsonl`);
  const lit = (v: unknown) => (v === null ? "null" : typeof v === "boolean" ? String(v) : `'${(typeof v === "object" ? JSON.stringify(v) : String(v)).replace(/'/g, "''")}'`);
  /** The few PostgREST calls the script makes, as SQL. */
  const client = {
    from(table: string) {
      let head = "", tail = "", one = false;
      const where: string[] = [];
      const set = (v: Record<string, unknown>) => Object.entries(v).map(([k, x]) => `${k} = ${lit(x)}`).join(", ");
      const q: any = {
        select: (cols: string) => ((head ? (tail += ` returning ${cols}`) : (head = `select ${cols} from ${table}`)), q),
        update: (v: Record<string, unknown>) => ((head = `update ${table} set ${set(v)}`), q),
        insert: (v: Record<string, unknown>) => ((head = `insert into ${table} (${Object.keys(v)}) values (${Object.values(v).map(lit)})`), q),
        single: () => ((one = true), q),
        delete: () => ((head = `delete from ${table}`), q),
        upsert: (rows: Record<string, unknown>[]) => ((head = `insert into ${table} (${Object.keys(rows[0])}) values ${rows.map((r) => `(${Object.values(r).map(lit)})`)}
          on conflict (title_key) do update set category = excluded.category, section = excluded.section, rule = excluded.rule`), q),
        filter: (c: string, _op: "imatch", v: string) => (where.push(`${c} ~* ${lit(v)}`), q),
        not: (c: string, _op: "imatch", v: string) => (where.push(`${c} !~* ${lit(v)}`), q),
        eq: (c: string, v: unknown) => (where.push(`${c} = ${lit(v)}`), q),
        is: (c: string) => (where.push(`${c} is null`), q),
        gt: (c: string, v: unknown) => (where.push(`${c} > ${lit(v)}`), q),
        in: (c: string, v: unknown[]) => (where.push(`${c} in (${v.map(lit)})`), q),
        order: (c: string) => ((tail = ` order by ${c}`), q),
        limit: (n: number) => ((tail += ` limit ${n}`), q),
        then: (ok: any, no: any) => pg.query(head + (where.length ? ` where ${where.join(" and ")}` : "") + tail).then(({ rows }) => ({ data: one ? rows[0] : rows, error: null })).then(ok, no),
      };
      return q;
    },
  };
  const table = async (name: string, key: string) =>
    Object.fromEntries((await pg.query<any>(`select * from ${name} order by ${key}`)).rows.map(({ [key]: id, ...r }) => [id, Object.values(r)]));
  const state = async () => ({ map: await table("job_function_title_map", "title_key"), jobs: await table("jobs", "id") });
  const placed = async () => Object.fromEntries((await pg.query<any>("select id, job_function_category c, job_function_section s from jobs order by id")).rows.map((r) => [r.id, [r.c, r.s]]));

  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    pg = new PGlite();
    await pg.exec(`create table jobs (id text primary key, title text, is_active boolean default true, status text default 'active',
        job_function_category text, job_function_section text, job_function_source text);
      create table job_function_title_map (title_key text primary key, category text, section text, rule text);
      create role anon; create role authenticated; create role service_role;`);
    await pg.exec(fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261213a_category_rewrite_runs.sql"), "utf8"));
  }, 60_000);
  beforeEach(async () => {
    fs.rmSync(log, { force: true });
    await pg.exec(`truncate jobs; truncate job_function_title_map; truncate category_rewrite_runs;
      insert into job_function_title_map values
        ('fire protection design engineer', '${SOFTWARE}', null, 'oldcat-only'), ('fire alarm & fire protection designer', '${DESIGN}', 'UI/UX Design', 'family:design'),
        ('payments engineer', '${SOFTWARE}', 'Backend Engineering', 'family:eng'), ('medical director', 'Healthcare', null, 'word');
      insert into jobs values
        ('a', 'Fire Protection Design Engineer', true, 'active', '${SOFTWARE}', null, 'rules'),
        ('b', 'Fire Alarm & Fire Protection Designer', true, 'active', '${DESIGN}', 'UI/UX Design', 'rules+section-only'),
        ('c', 'Fire Protection Design Engineer', true, 'active', null, null, null),
        ('d', 'Prototypes Engineer', true, 'active', null, null, null),
        ('e', 'Medical Director', true, 'active', 'Healthcare', null, 'rules'),
        ('f', 'Payments Engineer', true, 'active', '${SOFTWARE}', 'Backend Engineering', 'rules'),
        ('g', 'Beekeeper', true, 'active', null, null, null),
        ('h', 'Fire Protection Design Engineer', false, 'expired', '${SOFTWARE}', null, 'rules');`);
  });
  afterAll(async () => { fs.rmSync(log, { force: true }); await pg?.close(); });

  it("a dry run counts and writes nothing", async () => {
    const before = await state();
    const out = await run(client);
    expect(out.rules).toMatchObject({ "subject:fire-protection": { titles: 2, jobs: 3 }, "subject:prototype": { titles: 1, jobs: 1 } });
    expect(out.live).toEqual({ jobs: 7, "no category": 3, "category, no section": 2, "role word only": 1 });
    expect(await state()).toEqual(before);
  });

  it("corrects the live jobs and the map, and nothing else", async () => {
    const before = await placed();
    await expect(run(client, { apply: true })).rejects.toThrow("--log");
    expect((await run(client, { apply: true, log })).written).toBe(4);
    expect(await placed()).toEqual({ ...before, a: FIRE, b: FIRE, c: FIRE, d: ["Production/Manufacturing", "Mechanical Design & Manufacturing"] });
    const { map } = await state();
    expect(map["prototypes engineer"], "the next job with this title is placed at the insert").toEqual(["Production/Manufacturing", "Mechanical Design & Manufacturing", "subject:prototype"]);
    expect(map["beekeeper"]).toBeUndefined();
    expect((await run(client, { apply: true, log })).written, "a second run").toBe(0);
  });

  // Row 367: a director filed under HR, a technology architect filed under buildings, and titles that name nothing.
  const HR = "Human Resource/Administrative/Legal";
  const BUILDINGS = "Real Estate/Architecture";
  it("moves the titles that name one function, and never empties a category", async () => {
    await pg.exec(`truncate jobs; truncate job_function_title_map;
      insert into job_function_title_map values ('director of sales', '${HR}', 'Human Resource', 'pill:hr-director'), ('managing director', '${HR}', 'Human Resource', 'pill:hr-director'),
        ('cloud architect', '${BUILDINGS}', 'Architecture', 'family:arch'), ('chief engineer', '${SOFTWARE}', null, 'word');
      insert into jobs values
        ('a', 'Director of Sales', true, 'active', '${HR}', 'Human Resource', 'rules'),
        ('b', 'Managing Director', true, 'active', '${HR}', 'Human Resource', 'rules'),
        ('c', 'Cloud Architect', true, 'active', '${BUILDINGS}', 'Architecture', 'rules'),
        ('d', 'Chief Engineer', true, 'active', '${SOFTWARE}', null, 'rules'),
        ('e', 'Architect', true, 'active', '${BUILDINGS}', 'Architecture', 'rules'),
        ('f', 'Director of Sales', true, 'active', 'Sales', 'Sales Management', 'rules'),
        ('g', 'Director of Sales', true, 'active', null, null, null),
        ('h', 'Director of Product Marketing', true, 'active', '${HR}', 'Human Resource', 'rules');`);
    const before = await state();
    const dry = await run(client);
    expect(dry.rules).toMatchObject({ "shape:director": { titles: 1, jobs: 1 }, "shape:technology-architect": { titles: 1, jobs: 1 } });
    expect(Object.fromEntries(Object.entries(dry["names no function"]).map(([shape, { jobs }]) => [shape, jobs]))).toEqual({ director: 1, engineer: 1, architect: 1 });
    expect(await state()).toEqual(before);

    const was = await placed();
    expect((await run(client, { apply: true, log })).written).toBe(2);
    expect(await placed()).toEqual({ ...was, a: ["Sales", "Sales Management"], c: [SOFTWARE, null] });
    const after = await state();
    expect(after.map["director of sales"], "the next one is placed right at the insert").toEqual(["Sales", "Sales Management", "shape:director"]);
    expect(after.map["managing director"]).toEqual(before.map["managing director"]);
    expect(after.jobs.a.at(-1)).toMatch(/\+shape$/);
    expect((await undo(client, log)).written).toBe(2);
    expect(await state()).toEqual(before);
  });

  it("stops at the limit, continues in a second run, and puts every value back", async () => {
    const before = await state();
    expect((await run(client, { apply: true, log, limit: 1 })).written).toBe(1);
    expect((await run(client, { apply: true, log })).written).toBe(3);
    expect((await undo(client, log)).written).toBe(4);
    expect(await state()).toEqual(before);
  });

  // Row 378: the category a job had before was nowhere in the database, so a count of what moved had to be worked out.
  describe("the record of a run", () => {
    const SELECT = "select actor, mode, status, row_limit, rows_considered::int, rows_changed::int, before_counts, after_counts, destination_counts, error from category_rewrite_runs order by started_at";
    const runs = async () => (await pg.query<any>(SELECT)).rows;
    const moves = { [`${SOFTWARE} -> ${FIRE[0]}`]: 1, [`${DESIGN} -> ${FIRE[0]}`]: 1, [`(none) -> ${FIRE[0]}`]: 1, "(none) -> Production/Manufacturing": 1 };

    it("says what each category was before, and adds up", async () => {
      await run(client);
      expect(await runs(), "a dry run writes nothing").toEqual([]);
      await run(client, { apply: true, log });
      await undo(client, log);
      const [applied, undone] = await runs();
      expect(applied).toMatchObject({ actor: "scripts/apply-job-function-subject-rules.ts", mode: "apply", status: "completed", row_limit: null, rows_considered: 7, rows_changed: 4, destination_counts: moves });
      expect(applied.before_counts).toEqual({ [SOFTWARE]: 2, [DESIGN]: 1, "(none)": 3, Healthcare: 1 });
      expect(applied.after_counts).toEqual({ [SOFTWARE]: 1, [DESIGN]: 0, "(none)": 1, Healthcare: 1, [FIRE[0]]: 3, "Production/Manufacturing": 1 });
      expect(undone).toMatchObject({ actor: "scripts/apply-job-function-subject-rules.ts --undo", status: "completed", rows_changed: 4 });
      expect(undone.destination_counts).toEqual(Object.fromEntries(Object.entries(moves).map(([move, n]) => [move.split(" -> ").reverse().join(" -> "), n])));
    });

    it("keeps the count of what it had changed when it dies half way", async () => {
      let updates = 0;
      const dies = { from: (table: string) => {
        const q = client.from(table);
        const update = q.update;
        q.update = (v: Record<string, unknown>) => { if (table === "jobs" && ++updates === 2) throw new Error("connection lost"); return update(v); };
        return q;
      } };
      await expect(run(dies, { apply: true, log })).rejects.toThrow("connection lost");
      const [died] = await runs();
      expect(died).toMatchObject({ status: "failed", error: "connection lost", rows_changed: 1 });
      expect(Object.values(died.destination_counts)).toEqual([1]);
    });
  });

  it("the count on the run page and the rule file agree about each title, and a title with an unknown subject is counted", async () => {
    const titles = ["Payments Engineer", "Beekeeping Engineer", "Product Designer", "BIM Designer", "Senior Engineer", "Software Engineer", "Data Engineer",
      "Data Center Engineer", "UX Designer", "Aiming Engineer", "AI Engineer", "Node.js Engineer", "Back-End Engineer", "Engineering Manager", "Sales Engineer", "PRODUCT ENGINEER"];
    await pg.exec(`truncate jobs; insert into jobs values ${titles.flatMap((t) => [SOFTWARE, DESIGN, "Healthcare"].map((c) => `(${lit(`${t}|${c}`)}, ${lit(t)}, true, 'active', ${lit(c)}, null, null)`))}`);
    const { data } = await filterRoleWordOnly(client.from("jobs").select("id").eq("is_active", true));
    const counted = data.map((r: any) => r.id).sort();
    expect(counted).toEqual(titles.flatMap((t) => [SOFTWARE, DESIGN, "Healthcare"].filter((c) => isRoleWordOnly(t, c)).map((c) => `${t}|${c}`)).sort());
    expect(counted).toContain(`Beekeeping Engineer|${SOFTWARE}`);
    expect(counted).not.toContain(`Software Engineer|${SOFTWARE}`);
  });

  it("the read-only query runs", async () => {
    const { rows } = await pg.query<any>(fs.readFileSync(path.join(process.cwd(), "supabase/scripts/job-function-named-titles.sql"), "utf8"));
    expect(rows.map((r) => [r.title, r.in_map, r.map_rule, r.live_jobs])).toContainEqual(["prototypes engineer", false, null, 1]);
  });
});
