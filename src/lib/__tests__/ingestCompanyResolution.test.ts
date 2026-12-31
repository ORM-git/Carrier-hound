import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { boardCompanySlug } from "../jobs/atsSourceTypes";

type Row = Record<string, any>;

/**
 * A small in-memory stand-in for the Supabase client: enough of the query builder for the company
 * resolution path (select + eq + maybeSingle + insert). No ilike, because resolution no longer
 * guesses at names.
 */
type DbError = { code: string; message: string };
function fakeDb(state: { companies: Row[]; lookupError?: DbError; onInsert?: () => DbError }) {
  const inserted: Row[] = [];
  const from = (table: string) => {
    const filters: [string, any][] = [];
    const rows = () => (table === "companies" ? state.companies : []);
    const q: any = {
      select: () => q,
      eq: (col: string, val: any) => {
        filters.push([col, val]);
        return q;
      },
      ilike: (col: string, val: string) => {
        filters.push([col, val]);
        return q;
      },
      limit: async (n: number) => ({
        data: rows().filter((r) => filters.every(([c, v]) => r[c] === v)).slice(0, n),
        error: null,
      }),
      maybeSingle: async () =>
        table === "companies" && state.lookupError
          ? { data: null, error: state.lookupError }
          : { data: rows().filter((r) => filters.every(([c, v]) => r[c] === v))[0] ?? null, error: null },
      insert: (rowsToInsert: Row[]) => {
        if (state.onInsert) {
          const error = state.onInsert();
          return { select: () => ({ maybeSingle: async () => ({ data: null, error }) }) };
        }
        const created = rowsToInsert.map((r, i) => ({ id: `new-${inserted.length + i + 1}`, ...r }));
        inserted.push(...created.map((r) => ({ table, ...r })));
        return { select: () => ({ maybeSingle: async () => ({ data: { id: created[0]?.id }, error: null }) }) };
      },
    };
    return q;
  };
  return { client: { from } as any, inserted };
}

const config = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../../../scripts/config/companies-scheduled.json"), "utf8")
) as { name: string; type: string; target: string }[];

const board = (type: string, name: string) => {
  const found = config.find((b) => b.type === type && b.name === name);
  if (!found) throw new Error(`board not in config: ${type} ${name}`);
  return found;
};

async function loadIngest() {
  vi.resetModules();
  // Non-literal path: run the real ingest module without pulling scripts/** into the app type-check.
  const ingestPath = "../../../scripts/ingest";
  return (await import(/* @vite-ignore */ ingestPath)) as any;
}

async function resolve(b: { name: string; type: string; target: string }, companies: Row[]) {
  const ingest = await loadIngest();
  const db = fakeDb({ companies });
  await ingest.detectSchemaCapabilities(db.client);
  const slug = boardCompanySlug(b.target, b.name);
  const id = await ingest.getOrCreateCompany(db.client, b.name, slug, b.type, undefined, {
    boardTarget: b.target,
  });
  return { id, inserted: db.inserted, slug };
}

describe("company resolution for boards whose target is not a slug", () => {
  it("resolves the company discovery created under the raw target, for every name-variant pair", async () => {
    // QA2's pairs. Discovery stores each board's company under the raw target, so resolving a
    // board must land on that row. No board link is seeded: that path is gone.
    const pairs: [string, string][] = [
      ["Rivet", "Rivet Industries"],
      ["KlearNow", "KlearNow.ai"],
      ["Augur", "Augur Initiative"],
      ["ASI", "ASI Hastings"],
      ["Tomo", "Tomo Mortgage"],
    ];

    for (const [firstName, secondName] of pairs) {
      for (const name of [firstName, secondName]) {
        const b = config.find((c) => c.name === name);
        if (!b) throw new Error(`board not in config: ${name}`);
        const stored = { id: `c-${name}`, name, slug: b.target };
        const { id, inserted } = await resolve(b, [stored]);
        expect(id, name).toBe(stored.id);
        expect(inserted, name).toHaveLength(0);
      }
    }
  });

  it("resolves an accented employer name whose first word is not three ASCII characters", async () => {
    // Hôpital Fribourgeois: accented first word, host-shaped target. Nothing here depends on a
    // prefix search, so the accent cannot lose the row.
    const hopital = board("oracle", "Hôpital Fribourgeois");
    const stored = { id: "c-hopital", name: "Hôpital Fribourgeois", slug: hopital.target };
    const { id, inserted, slug } = await resolve(hopital, [stored]);
    expect(slug).toBe("hopital-fribourgeois");
    expect(id).toBe("c-hopital");
    expect(inserted).toHaveLength(0);

    // At Home: two-letter first word, same shape.
    const atHome = board("oracle", "At Home");
    const storedAtHome = { id: "c-athome", name: "At Home", slug: atHome.target };
    const second = await resolve(atHome, [storedAtHome]);
    expect(second.id).toBe("c-athome");
    expect(second.inserted).toHaveLength(0);
  });

  it("resolves a dotted ashby target to the row discovery created for it", async () => {
    const b = board("ashby", "Ambient.ai");
    const stored = { id: "c-ambient", name: "Ambient.ai", slug: b.target };
    const { id, inserted, slug } = await resolve(b, [stored]);
    expect(slug).toBe("ambient-ai");
    expect(id).toBe("c-ambient");
    expect(inserted).toHaveLength(0);
  });

  it("keeps each board on its own row when two boards share a slug, in both processing orders", async () => {
    // The cache crosses boards inside one ingest run, so this test runs both boards through one
    // module instance. ASI (ashby, host target) derives the slug "asi", which is ASI Hastings'
    // (greenhouse) own target. A row cached under the derived slug would hand one board the other
    // employer's row.
    const asi = board("ashby", "ASI");
    const asiHastings = board("greenhouse", "ASI Hastings");
    expect(boardCompanySlug(asi.target, asi.name)).toBe("asi");
    expect(asiHastings.target).toBe("asi");

    for (const order of [
      [asi, asiHastings],
      [asiHastings, asi],
    ]) {
      const ingest = await loadIngest(); // one module instance for both boards
      const db = fakeDb({
        companies: [
          { id: "c-asi", name: "ASI", slug: asi.target },
          { id: "c-asi-hastings", name: "ASI Hastings", slug: asiHastings.target },
        ],
      });
      await ingest.detectSchemaCapabilities(db.client);

      const resolved: Record<string, string | null> = {};
      for (const b of order) {
        resolved[b.name] = await ingest.getOrCreateCompany(
          db.client,
          b.name,
          boardCompanySlug(b.target, b.name),
          b.type,
          undefined,
          { boardTarget: b.target }
        );
      }

      expect(resolved["ASI"], order.map((b) => b.name).join(" then ")).toBe("c-asi");
      expect(resolved["ASI Hastings"], order.map((b) => b.name).join(" then ")).toBe("c-asi-hastings");
      expect(db.inserted).toHaveLength(0);
    }
  });

  it("falls back to the name-derived slug when the board has no row of its own", async () => {
    // Accepted merge, not identity: ASI has no row under its own host target, and "asi" is taken
    // by ASI Hastings, so the second lookup keeps the row count at one rather than inserting.
    const b = board("ashby", "ASI");
    const { id, inserted } = await resolve(b, [{ id: "c-asi-hastings", name: "ASI Hastings", slug: "asi" }]);
    expect(id).toBe("c-asi-hastings");
    expect(inserted).toHaveLength(0);
  });

  it("inserts exactly one row with the name-derived slug when the employer has no row", async () => {
    const b = board("oracle", "ACI Worldwide");
    const { id, inserted, slug } = await resolve(b, []);
    expect(slug).toBe("aci-worldwide");
    expect(id).toBe("new-1");
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ table: "companies", name: "ACI Worldwide", slug: "aci-worldwide" });
  });
});

// 31 Dec 2026: both errors were dropped, so the job was saved with no company and nothing was logged.
describe("a failed company read or write is not silent", () => {
  const b = board("oracle", "ACI Worldwide");
  const slug = boardCompanySlug(b.target, b.name);
  const run = async (state: Parameters<typeof fakeDb>[0]) => {
    const ingest = await loadIngest();
    // The capability probe reads the same table, so it runs against a healthy client first.
    await ingest.detectSchemaCapabilities(fakeDb({ companies: [] }).client);
    const db = fakeDb(state);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const id = await ingest.getOrCreateCompany(db.client, b.name, slug, b.type, undefined, { boardTarget: b.target });
    const warned = warn.mock.calls.map((c) => String(c[0])).filter((line) => line.includes("company resolution"));
    warn.mockRestore();
    return { id, inserted: db.inserted, warned };
  };

  it("uses the row another shard inserted between the lookup and the insert", async () => {
    const companies: Row[] = [];
    const onInsert = () => {
      companies.push({ id: "c-raced", name: b.name, slug });
      return { code: "23505", message: "duplicate key value violates unique constraint" };
    };
    expect(await run({ companies, onInsert })).toEqual({ id: "c-raced", inserted: [], warned: [] });
  });

  it("records any other insert error and leaves the company unresolved", async () => {
    const onInsert = () => ({ code: "42501", message: "permission denied for table companies" });
    const { id, warned } = await run({ companies: [], onInsert });
    expect(id).toBeNull();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("permission denied for table companies");
  });

  it("records a failed lookup and inserts nothing", async () => {
    const lookupError = { code: "57014", message: "canceling statement due to statement timeout" };
    const { id, inserted, warned } = await run({ companies: [], lookupError });
    expect(id).toBeNull();
    expect(inserted).toHaveLength(0);
    expect(warned[0]).toContain("statement timeout");
  });
});

describe("cleanup reads the shared employer-ATS list", () => {
  it("protects boards from the 45-day rule for every employer ATS type, not just the original six", async () => {
    vi.resetModules();
    const cleanupPath = "../../../scripts/cleanup";
    const { isAtsJob } = (await import(/* @vite-ignore */ cleanupPath)) as any;

    for (const type of ["greenhouse", "oracle", "careerplug", "paylocity", "bamboohr", "jazzhr"]) {
      expect(isAtsJob({ source: type }), type).toBe(true);
      expect(isAtsJob({ source: `${type}-board` }), `${type}-board`).toBe(true);
    }
    expect(isAtsJob({ source: "remotive" })).toBe(false);
    expect(isAtsJob({ source: "remoteok", source_type: "aggregator" })).toBe(false);
    expect(isAtsJob({ source: "jsonld" })).toBe(false);
    expect(isAtsJob({ source_type: "ats" })).toBe(true);
  });
});
