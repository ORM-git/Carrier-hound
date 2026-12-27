// Row 296: nothing wrote jobs.city, city_source or city_status. These cells run the decision, and the backfill on a real
// PostgreSQL (PGlite) with the CHECK constraints of 20261216b.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { TRUSTED_CITIES } from "@/lib/geo/cities";
import { locationMatchesFilter } from "@/lib/jobs/locationFilter";
import { deriveJobCity } from "@/lib/jobs/jobCity";
import { comparableJobColumns } from "../../../../scripts/utils/jobContentFingerprint";
import { run } from "../../../../scripts/backfill-job-city";

const answer = (job: Parameters<typeof deriveJobCity>[0]) => Object.values(deriveJobCity(job));

describe("deriveJobCity", () => {
  it.each([
    ["a city in the location", { location: "Bengaluru, Karnataka, India" }, ["Bengaluru", "location", "resolved"]],
    ["another spelling of it", { location: "Bangalore" }, ["Bengaluru", "location", "resolved"]],
    ["no location, a city in the title", { location: "", title: "Software Engineer - Bangalore" }, ["Bengaluru", "title", "resolved"]],
    ["the adapters' word for no location", { location: "Unspecified", title: "Nurse (Pune)" }, ["Pune", "title", "resolved"]],
    ["only a labelled place in the body", { title: "Nurse", description: "We have an office in London.\nLocation: Pune, India" }, ["Pune", "description", "resolved"]],
    ["a body that only names an office", { title: "Nurse", description: "We have an office in London." }, [null, null, "unresolved"]],
    ["a remote job that names a city", { location: "Berlin, Germany", remote: true }, [null, null, "remote"]],
    ["a remote location", { location: "Remote" }, [null, null, "remote"]],
    ["two cities", { location: "San Francisco, CA; New York, NY" }, [null, null, "multi"]],
    ["a city, and a place that the registry does not hold", { location: "London; Manchester" }, [null, null, "multi"]],
    ["nothing", { location: "Hybrid" }, [null, null, "unresolved"]],
    ["a place that the registry does not hold, and a city in the title", { location: "Hamburg, Germany", title: "Engineer, London team" }, [null, null, "unresolved"]],
    ["a state with the name of a city", { location: "Albany, New York" }, [null, null, "unresolved"]],
    ["a city in that state", { location: "Seattle, Washington" }, ["Seattle", "location", "resolved"]],
    ["a city and its metro", { location: "Gurugram, Delhi NCR" }, ["Gurugram", "location", "resolved"]],
    ["the name inside a longer word", { location: "Mansfield, MA" }, [null, null, "unresolved"]],
    ["the same name in another country", { location: "Dublin, OH", country_code: "US" }, [null, null, "unresolved"]],
    ["the ingest's code for no country", { location: "Unspecified", title: "Engineer, Pune", country_code: "XX" }, ["Pune", "title", "resolved"]],
    ["a common word in a title", { title: "Reading Tutor" }, [null, null, "unresolved"]],
  ])("%s", (_name, job, want) => {
    expect(answer(job)).toEqual(want);
  });

  it("each registry name gives a city that the location filter also finds in it", () => {
    for (const name of TRUSTED_CITIES.flatMap((c) => [c.name, ...(c.aliases ?? [])])) {
      const { city } = deriveJobCity({ location: name });
      expect(city, name).not.toBeNull();
      expect(locationMatchesFilter(name, city!), name).toBe(true);
    }
  });

  it("the ingest never rewrites a stored row only for its city", () => {
    expect(comparableJobColumns(["title", "city", "city_source", "city_status"])).toEqual(["is_active", "status", "title"]);
  });
});

describe("the backfill", () => {
  let pg: PGlite;
  /** The few PostgREST calls the script makes, as SQL. */
  const client = {
    from(table: string) {
      let head = "", tail = "";
      const where: string[] = [];
      const lit = (v: unknown) => (v === null ? "null" : typeof v === "boolean" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
      const q: any = {
        select: (cols: string) => ((head = `select ${cols} from ${table}`), q),
        update: (v: Record<string, unknown>) => ((head = `update ${table} set ${Object.entries(v).map(([k, x]) => `${k} = ${lit(x)}`).join(", ")}`), q),
        eq: (c: string, v: unknown) => (where.push(`${c} = ${lit(v)}`), q),
        gt: (c: string, v: unknown) => (where.push(`${c} > ${lit(v)}`), q),
        in: (c: string, v: unknown[]) => (where.push(`${c} in (${v.map(lit)})`), q),
        order: (c: string) => ((tail = ` order by ${c}`), q),
        limit: (n: number) => ((tail += ` limit ${n}`), q),
        then: (ok: any, no: any) => pg.query<any>(head + (where.length ? ` where ${where.join(" and ")}` : "") + tail).then(({ rows }) => ({ data: rows, error: null }), (error) => ({ data: null, error })).then(ok, no),
      };
      return q;
    },
  };
  const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
  const stored = async () => (await pg.query<any>("select city, city_source, city_status, writes from jobs order by id")).rows.map((r) => Object.values(r));

  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    pg = new PGlite();
    // `writes` stands for updated_at: it moves on each update of the row, whatever the update holds.
    await pg.exec(`create table jobs (id uuid primary key, title text, location text, remote boolean, country_code text, is_active boolean default true, writes int default 0);
      create table job_descriptions (job_id uuid primary key, description_text text);
      create function count_write() returns trigger language plpgsql as $$ begin new.writes := old.writes + 1; return new; end $$;
      create trigger count_write before update on jobs for each row execute function count_write();`);
    await pg.exec(fs.readFileSync(path.join(process.cwd(), "supabase/migrations/20261216b_jobs_city_columns.sql"), "utf8"));
  }, 60_000);
  beforeEach(async () => {
    await pg.exec(`truncate jobs; truncate job_descriptions;
      insert into jobs (id, title, location, remote, country_code, is_active) values
        ('${id(1)}', 'Engineer', 'Bengaluru, Karnataka, India', false, 'IN', true), ('${id(2)}', 'Engineer, Pune', '', false, 'IN', true),
        ('${id(3)}', 'Engineer', 'Berlin, Germany', true, 'DE', true), ('${id(4)}', 'Engineer', 'London; Paris', false, null, true),
        ('${id(5)}', 'Engineer', 'Hamburg, Germany', false, 'DE', true), ('${id(6)}', 'Nurse', 'Unspecified', false, null, true),
        ('${id(7)}', 'Engineer', 'Mumbai, India', false, 'IN', false);
      insert into job_descriptions values ('${id(6)}', 'Location: Chennai');`);
  });
  afterAll(async () => { await pg?.close(); });

  const FILLED = [["Bengaluru", "location", "resolved", 1], ["Pune", "title", "resolved", 1], [null, null, "remote", 1], [null, null, "multi", 1], [null, null, "unresolved", 1], ["Chennai", "description", "resolved", 1], [null, null, null, 0]];

  it("a dry run writes nothing", async () => {
    expect(await run(client, { pauseMs: 0 })).toMatchObject({ live: 6, change: 6, written: 0 });
    expect((await stored()).every((row) => row[2] === null && row[3] === 0)).toBe(true);
  });

  it("fills each live row, inside both CHECK constraints, and a second pass writes zero rows", async () => {
    expect((await run(client, { apply: true, pauseMs: 0 })).written).toBe(6);
    expect(await stored()).toEqual(FILLED);
    expect(await run(client, { apply: true, pauseMs: 0 })).toMatchObject({ live: 6, change: 0, written: 0 });
    expect(await stored()).toEqual(FILLED);
  });

  it("stops at the limit and goes on from the id that it printed", async () => {
    const first = await run(client, { apply: true, limit: 2, pauseMs: 0 });
    expect(first).toMatchObject({ written: 2, after: id(2) });
    expect((await run(client, { apply: true, after: first.after, pauseMs: 0 })).written).toBe(4);
    expect(await stored()).toEqual(FILLED);
  });

  it("writes only the row whose location changed", async () => {
    await run(client, { apply: true, pauseMs: 0 });
    await pg.exec(`update jobs set location = 'Chennai, India' where id = '${id(1)}'`);
    expect((await run(client, { apply: true, pauseMs: 0 })).written).toBe(1);
    expect((await stored())[0].slice(0, 3)).toEqual(["Chennai", "location", "resolved"]);
  });
});
