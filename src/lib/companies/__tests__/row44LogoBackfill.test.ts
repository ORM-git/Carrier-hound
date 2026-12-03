import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACTION, RESOLVER_GAP_HOSTS, classify, plan, render, repoRows, toCsv, type LogoClass, type Row } from "../../../../scripts/analysis/row44-logo-backfill";
import { isAtsHost, ATS_HOST_KEYWORDS } from "../logoResolver";

/** Row 44 backfill: one fixture set goes through the TS dry run and the show-only SQL; both must agree. */
const ROOT = path.resolve(__dirname, "../../../..");
const SB = "https://proj.supabase.co";
const BUCKET = `${SB}/storage/v1/object/public/company-logos/`;
const SQL = fs.readFileSync(path.join(ROOT, "docs/proposed/executable/20261203_row44_company_logo_backfill.NOT_APPLIED.sql"), "utf8");
const migration = (f: string) => fs.readFileSync(path.join(ROOT, `supabase/migrations/${f}.sql`), "utf8");
const uid = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SHA = "c".repeat(64);

type Fixture = [expected: LogoClass, row: Partial<Row>];
const FIXTURES: Fixture[] = [
  ["hosted", { logo_url: `${BUCKET}${uid(1)}/${SHA}.png` }],
  ["stored_domain", { logo_url: `${BUCKET}${uid(2)}/${SHA}.png`, logo_status: "pending", domain: "acme.com" }], // verified broken
  ["under_review", { domain: "held.com", blocked: true }],
  ["stored_job_logo", { job_logo_urls: [`${BUCKET}${uid(4)}/${SHA}.png`], job_urls: ["https://acme.keka.com"] }],
  ["no_domain", { job_logo_urls: [`${BUCKET}${uid(99)}/${SHA}.png`] }], // another company's logo is never copied
  ["stored_domain", { domain: "www.acme.com" }],
  ["stored_domain", { domain: "boards.greenhouse.io", careers_url: "https://careers.acme.com/jobs" }],
  ["stored_domain", { domain: "acme.com", job_urls: ["https://acme.keka.com"] }], // own domain wins
  ["vendor_gap", { domain: "acme.keka.com", careers_url: "https://acme.com" }], // resolver would pick the vendor first
  ["vendor_gap", { job_urls: ["https://jobs.gem.com"], ats_type: "gem", slug: "x10" }],
  ["vendor_gap", { job_urls: ["https://acme.zohorecruit.in", "https://acme.com"] }],
  ["job_url_domain", { job_urls: ["https://careers.acme.com"] }],
  ["job_url_domain", { job_urls: ["https://notgreenhouse.io"] }], // lookalike, not a subdomain
  ["board_probe", { ats_type: "greenhouse", slug: "x14", job_urls: ["https://boards.greenhouse.io"] }],
  ["ats_only", { ats_type: "jazzhr", job_urls: ["https://acme.applytojob.com"] }],
  ["ats_only", { job_urls: ["https://www.linkedin.com", "https://remoteok.com"] }],
  ["ats_only", { domain: "jobs.lever.co" }],
  ["no_domain", {}],
  ["no_domain", { domain: "localhost", careers_url: "not a url", job_urls: ["https://10.0.0.1"] }],
  ["stored_domain", { logo_url: "https://cdn.vendor.example/a.png", domain: "ext.com" }], // external logo is not hosted
];
const rows: Row[] = FIXTURES.map(([, r], i) => ({ id: uid(i + 1), name: `Co ${i + 1}`, slug: `s${i + 1}`, ...r }));
const expected = FIXTURES.map(([c]) => c);

describe("classifier", () => {
  it.each(FIXTURES.map(([c], i) => [i + 1, c] as const))("fixture %i is %s", (n, cls) => {
    expect(classify(rows[n - 1], SB)).toBe(cls);
  });

  it("no ATS or aggregator host is ever fillable, whichever field states it", () => {
    for (const host of [...ATS_HOST_KEYWORDS, ...RESOLVER_GAP_HOSTS]) {
      for (const h of [host, `tenant.${host}`]) {
        for (const r of [{ domain: h }, { careers_url: `https://${h}/x` }, { job_urls: [`https://${h}`] }]) {
          expect(ACTION[classify({ id: uid(1), name: "X", ...r }, SB)], `${h} ${JSON.stringify(r)}`).toBe("none");
        }
      }
    }
  });

  it("queued rows are not counted again, and the CSV escapes names", () => {
    const queued = plan([{ id: uid(1), name: 'A "B", C', domain: "a.com", logo_status: "failed" }], SB);
    expect(queued[0]).toMatchObject({ cls: "stored_domain", wouldAct: false });
    expect(toCsv(queued)).toContain('"A ""B"", C"');
  });

  // Synthetic inputs, so board files changed by other work never break this test.
  it("repo mode joins seed domains, skips disabled and duplicate boards, and rejects unknown board types", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "row44-"));
    const put = (f: string, v: unknown) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), JSON.stringify(v)); };
    const b = (type: string, target: string, enabled = true) => ({ id: `${type}-${target}`, name: target, type, target, enabled });
    put("scripts/scraper/company_seeds.json", { layer1_public_ats: [{ ats: "greenhouse", token: "acme", canonical_domain: "acme.com" }] });
    put("data/ats-candidates.json", [{ ats: "greenhouse", token: "acme", job_count: 7 }]);
    put("data/ats-company-registry.json", [b("greenhouse", "acme"), b("ashby", "off", false)]);
    put("scripts/config/companies-scheduled.json", [b("greenhouse", "acme"), b("lever", "leverco"), b("keka", "kekaco"), b("jazzhr", "jazzco")]);
    const r = plan(repoRows(root), null);
    expect(r.map((x) => [x.row.id, x.cls])).toEqual([["greenhouse-acme", "stored_domain"], ["lever-leverco", "board_probe"], ["keka-kekaco", "vendor_gap"], ["jazzhr-jazzco", "ats_only"]]);
    expect(render(r, false)).toContain("Would enqueue: 2 (stored domain 1;");
    put("scripts/config/companies-scheduled.json", [b("newvendor", "x")]);
    expect(() => repoRows(root)).toThrow(/newvendor/);
  });
});

describe("show-only SQL", () => {
  let db: PGlite;
  const configured = (apply: "on" | "off", sql = SQL) =>
    sql.replace("'https://YOUR-PROJECT-REF.supabase.co', false", `'${SB}', false`).replace("'row44.apply', 'off'", `'row44.apply', '${apply}'`);
  const run = async (apply: "on" | "off") => {
    const res = await db.exec(configured(apply));
    return Object.fromEntries((res[res.length - 1].rows as any[]).map((r) => [r.class, r]));
  };
  const state = async () => (await db.query<any>("SELECT id, logo_url, logo_status, logo_source, domain FROM companies ORDER BY id")).rows;

  afterEach(async () => { await db?.close(); });
  beforeEach(async () => {
    db = new PGlite();
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.companies (id uuid PRIMARY KEY, name text NOT NULL, slug text UNIQUE NOT NULL, domain text, careers_url text, ats_type text, logo_url text);
      CREATE TABLE public.jobs (id serial PRIMARY KEY, company_id uuid, status text, is_active boolean, apply_url text, source_url text, logo_url text);`);
    await db.exec(migration("20261122_company_logo_contract"));
    await db.exec(migration("20261123_company_logo_review_state"));
    for (const r of rows) {
      await db.query("INSERT INTO companies (id,name,slug,domain,careers_url,ats_type,logo_url,logo_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [r.id, r.name, r.slug, r.domain ?? null, r.careers_url ?? null, r.ats_type ?? null, r.logo_url ?? null, r.logo_status ?? null]);
      const urls = r.job_urls?.length ? r.job_urls : [null];
      for (const u of urls) await db.query("INSERT INTO jobs (company_id,status,is_active,apply_url,logo_url) VALUES ($1,'active',true,$2,$3)", [r.id, u && `${u}/job?x=1`, r.job_logo_urls?.[0] ?? null]);
      if (r.blocked) await db.query("SELECT set_company_logo_review($1,'hold','fixture','owner')", [r.id]);
    }
  });

  it("classifies every fixture exactly as the TS dry run does", async () => {
    await run("off");
    const got = (await db.query<any>("SELECT class FROM pg_temp.row44_plan ORDER BY id")).rows.map((r) => r.class);
    expect(got).toEqual(expected);
  });

  it("dry run changes nothing and prints the same would-fill counts as the TS dry run", async () => {
    const before = await state();
    const t = await run("off");
    expect(await state()).toEqual(before);
    for (const c of Array.from(new Set(expected))) {
      const acting = plan(rows, SB).filter((r) => r.cls === c && r.wouldAct).length;
      expect(t[c].would_copy + t[c].would_enqueue + t[c].review_first, c).toBe(acting);
      expect(t[c].applied).toBe(0);
    }
  });

  it("apply fills only the fixable classes, and a second apply changes nothing", async () => {
    const before = await state();
    await run("on");
    const after = await state();
    after.forEach((a: any, i: number) => {
      const cls = expected[i];
      if (cls === "stored_job_logo") expect(a).toMatchObject({ logo_url: rows[i].job_logo_urls![0], logo_status: "hosted", logo_source: "row44-job-logo-copy" });
      else if (ACTION[cls] === "enqueue") expect(a).toMatchObject({ logo_status: "pending", logo_url: before[i].logo_url, domain: before[i].domain });
      else expect(a).toEqual(before[i]);
    });
    const again = await run("on");
    expect(await state()).toEqual(after);
    for (const r of Object.values<any>(again)) expect(r.would_copy + r.would_enqueue).toBe(0);
  });

  it("an owner-rejected image is not copied", async () => {
    await db.query("SELECT set_company_logo_hash_rejection($1,$2,'reject','fixture','owner')", [uid(4), SHA]);
    const before = (await state())[3];
    await run("on");
    expect((await state())[3]).toEqual(before);
  });

  it("refuses to run with the placeholder origin or without the logo migrations", async () => {
    await expect(db.exec(SQL)).rejects.toThrow(/set row44.origin/);
    await db.exec("DROP FUNCTION public.enqueue_company_logos(uuid[], text)");
    await expect(db.exec(configured("off"))).rejects.toThrow(/20261122 and 20261123/);
  });

  it("host lists agree with the resolver and the script; the file is show-only and off by default", () => {
    const list = (fn: string) => Array.from(SQL.split(`FUNCTION pg_temp.${fn}(`)[1].split("]) k")[0].split("ARRAY[")[1].matchAll(/'([^']+)'/g), (m) => m[1]);
    // A host the resolver denies later is harmless here (the worker denies it); one it stops denying is not.
    expect(list("row44_is_ats").length).toBeGreaterThan(50);
    expect(list("row44_is_ats").filter((h) => !isAtsHost(h))).toEqual([]);
    expect(list("row44_is_gap")).toEqual(RESOLVER_GAP_HOSTS);
    expect(SQL).toContain("set_config('row44.apply', 'off', false)");
    expect(fs.readdirSync(path.join(ROOT, "supabase/migrations")).filter((f) => f.includes("row44"))).toEqual([]);
  });
});
