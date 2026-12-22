import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { boardCompanySlug, isSingleEmployerPageSourceType } from "../jobs/atsSourceTypes";

type Row = Record<string, any>;

/**
 * A small in-memory stand-in for the Supabase client: enough of the query builder for the company
 * resolution path (select + eq + maybeSingle + insert). No ilike, because resolution no longer
 * guesses at names.
 */
function fakeDb(state: { companies: Row[] }) {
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
      maybeSingle: async () => ({
        data: rows().filter((r) => filters.every(([c, v]) => r[c] === v))[0] ?? null,
        error: null,
      }),
      insert: (rowsToInsert: Row[]) => {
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

describe("a careers page read by a generic scraper", () => {
  const lookup = async (companies: Row[], name: string) => {
    const ingest = await loadIngest();
    const db = fakeDb({ companies });
    await ingest.detectSchemaCapabilities(db.client);
    const slug = boardCompanySlug("acme.com/careers", name);
    const id = await ingest.getOrCreateCompany(db.client, name, slug, "htmllist", undefined, {
      boardTarget: "acme.com/careers",
      slugIndex: new Map([["acme", "c-from-index"]]),
      lookupOnly: true,
    });
    return { id, inserted: db.inserted };
  };

  it("takes the existing company of the same name", async () => {
    expect((await lookup([{ id: "c-acme", name: "ACME", slug: "acme" }], "Acme")).id).toBe("c-acme");
  });

  it("refuses a company that only shares the slug", async () => {
    expect((await lookup([{ id: "c-other", name: "Acme Robotics", slug: "acme" }], "Acme")).id).toBeNull();
  });

  it("creates nothing when the company does not exist", async () => {
    expect(await lookup([], "Acme")).toEqual({ id: null, inserted: [] });
  });

  it("does not cover aggregator feeds, whose jobs belong to many employers", () => {
    for (const type of ["remoteok", "arbeitnow", "weworkremotely"]) expect(isSingleEmployerPageSourceType(type), type).toBe(false);
    expect(isSingleEmployerPageSourceType("wpjobs")).toBe(true);
  });
});

describe("a database error while resolving a company", () => {
  const err = (code: string) => ({ data: null, error: { code, message: `db ${code}` } });
  const row = (id: string) => ({ data: { id, name: "Acme" }, error: null });
  const none = { data: null, error: null };

  /** Answers the slug reads and the insert from two scripted queues; an exhausted read queue is a miss. */
  async function run(reads: any[], insert: any) {
    const ingest = await loadIngest();
    await ingest.detectSchemaCapabilities(fakeDb({ companies: [] }).client);
    let inserts = 0;
    const q: any = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => reads.shift() ?? none,
      insert: () => {
        inserts++;
        return { select: () => ({ maybeSingle: async () => insert }) };
      },
    };
    const id = await ingest.getOrCreateCompany({ from: () => q } as any, "Acme", "acme", "greenhouse");
    return { id, inserts };
  }

  it("retries a failed lookup once instead of treating it as a missing company", async () => {
    expect(await run([err("57014"), row("c-acme")], none)).toEqual({ id: "c-acme", inserts: 0 });
  });

  it("does not insert when the lookup keeps failing, and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await run([err("57014"), err("57014")], none)).toEqual({ id: null, inserts: 0 });
    expect(warn.mock.calls.flat().join("\n")).toContain("company resolution");
    warn.mockRestore();
  });

  it("takes the row another run inserted first", async () => {
    expect(await run([none, row("c-winner")], err("23505"))).toEqual({ id: "c-winner", inserts: 1 });
  });

  it("reports an insert that failed for any other reason", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await run([none], err("57014"))).toEqual({ id: null, inserts: 1 });
    expect(warn.mock.calls.flat().join("\n")).toContain("company resolution");
    warn.mockRestore();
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
