import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { buildDeps, coverageDecision, parseArgs, probeCoverage, reviewedWriteCommand, rollbackSql } from "../../../../scripts/repair-company-logos";
import { repairCompanyLogo } from "../logoRepair";
import { makePng } from "./pngFixture";

describe("company-logo-repair workflow (scheduled safety sweep)", () => {
  const wf = fs.readFileSync(path.resolve(__dirname, "../../../../.github/workflows/company-logo-repair.yml"), "utf8");
  it("is inert until LOGO_REPAIR_ENABLED, serialised, capped and never unlimited", () => {
    expect(wf).toMatch(/if: github\.ref == 'refs\/heads\/main' && \(github\.event_name == 'workflow_dispatch' \|\| vars\.LOGO_REPAIR_ENABLED == 'true'\)/);
    expect(wf).toContain('"$mode" == "write" && "$WRITE_ENABLED" != "true"');
    expect(wf).toContain('WRITE_ENABLED: ${{ vars.LOGO_REPAIR_ENABLED }}');
    expect(wf).toMatch(/concurrency:\n\s+group: company-logo-repair\n\s+cancel-in-progress: false/);
    expect(wf).toMatch(/\(\( limit < 1 \|\| limit > 200 \)\)/);
    expect(wf).toMatch(/--limit "\$LIMIT"/);
    expect(wf).not.toMatch(/--limit\s*$/m);
    // manual runs default to dry-run; only the gated schedule (or an explicit choice) writes
    expect(wf).toMatch(/default: dry-run/);
    expect(wf).toMatch(/VERIFY_ON_WRITE=25/);
    expect(wf).toMatch(/if \[\[ "\$mode" == "write" && "\$verify" == "0" \]\]; then verify=\$VERIFY_ON_WRITE; fi/);
  });

  it("a dispatched write run verifies logos, so a dispatch cannot report hosted_broken:0 without looking", () => {
    // The workflow's own shell block, run for real: the defect this replaces is a write run that verifies nothing,
    // so the assertion is on the number the block produces, not on the text of the line that produces it.
    const lines = wf.split("\n");
    const start = lines.findIndex((l) => /^\s*VERIFY_ON_WRITE=25\s*$/.test(l));
    expect(start).toBeGreaterThan(-1);
    let end = -1;
    for (let i = start + 1; i < lines.length; i += 1) {
      if (/^ {10}fi\s*$/.test(lines[i])) { end = i; break; }
    }
    expect(end).toBeGreaterThan(start);
    const block = lines.slice(start, end + 1).join("\n");
    const run = (event: string, mode: string, verify: string) =>
      execFileSync("bash", ["-c", `${block}\necho "$mode|$verify"`], {
        env: { ...process.env, EVENT: event, INPUT_MODE: mode, INPUT_VERIFY: verify },
        encoding: "utf8",
      }).trim();
    expect(run("workflow_dispatch", "write", "0")).toBe("write|25");
    expect(run("workflow_dispatch", "write", "40")).toBe("write|40");
    expect(run("workflow_dispatch", "dry-run", "0")).toBe("dry-run|0");
    expect(run("schedule", "", "")).toBe("write|25");
  });

  it("a dispatched run verifies hosted logos and still writes nothing; the schedule cap falls back to LOGO_REPAIR_LIMIT or 20", () => {
    // The default moved 0 -> 25 on 30 Dec 2026 (row 202): the trigger worker dispatches this workflow with no inputs,
    // so the workflow's own default is what runs, and 0 meant every dispatched sweep verified nothing and reported
    // success. The comment block above the default is why this reads the default as its own line rather than pinning
    // the three lines above it.
    expect(wf).toMatch(/verify:\n(?:[^\n]*\n)*?\s+default: '25'/);
    expect(wf).toMatch(/limit="\$\{INPUT_LIMIT:-\$\{VAR_LIMIT:-20\}\}"/);
    expect(wf).toMatch(/\(\( verify > 100 \)\)/);
    expect(wf).toMatch(/--verify "\$VERIFY"/);
    expect(wf).not.toMatch(/--verify 25/);
  });
});

describe("coverage probe", () => {
  const failingRpc = (code: string, message: string) =>
    ({ rpc: async () => ({ data: null, error: { code, message } }) }) as any;

  it("a probe that cannot answer is unavailable: not a missing migration, and not a lost run", async () => {
    const probe = await probeCoverage(failingRpc("57014", "canceling statement due to statement timeout"), "https://p.supabase.co");
    expect(probe).toBe("unavailable");
    const decision = coverageDecision(probe);
    expect(decision.migrated).toBe(true);
    expect(decision.coverageViaProbe).toBe(false);
  });

  it("only a positive does-not-exist refuses the write, and only an ok probe reads coverage through the view", () => {
    expect(coverageDecision("missing")).toEqual({ migrated: false, coverageViaProbe: false });
    expect(coverageDecision("ok")).toEqual({ migrated: true, coverageViaProbe: true });
  });

  it("retries once before giving up", async () => {
    let calls = 0;
    const sb = {
      rpc: async () => {
        calls += 1;
        return calls === 1 ? { data: null, error: { code: "57014", message: "timeout" } } : { data: {}, error: null };
      },
    } as any;
    expect(await probeCoverage(sb, "https://p.supabase.co")).toBe("ok");
    expect(calls).toBe(2);
  });
});

describe("repair-company-logos CLI guards", () => {
  it("requires an explicit bounded --limit (no empty or unlimited mode)", () => {
    expect(() => parseArgs([])).toThrow(/--limit is required/);
    expect(() => parseArgs(["--limit"])).toThrow(/needs a value/);
    expect(() => parseArgs(["--limit", ""])).toThrow(/integer/);
    expect(() => parseArgs(["--limit", "0"])).toThrow(/1\.\.200/);
    expect(() => parseArgs(["--limit", "201"])).toThrow(/1\.\.200/);
    expect(() => parseArgs(["--limit", "all"])).toThrow(/integer/);
    expect(parseArgs(["--limit", "40"])).toMatchObject({ limit: 40, write: false, concurrency: 4, verify: 25, trigger: "sweep" });
  });

  it("bounds concurrency/verify, rejects unknown flags and needs a manifest for a backfill write", () => {
    expect(() => parseArgs(["--limit", "5", "--concurrency", "9"])).toThrow(/1\.\.8/);
    expect(() => parseArgs(["--limit", "5", "--verify", "101"])).toThrow(/0\.\.100/);
    expect(() => parseArgs(["--limit", "5", "--missing-only"])).toThrow(/unknown flag/);
    expect(() => parseArgs(["--limit", "5", "--trigger", "cron"])).toThrow(/--trigger/);
    expect(() => parseArgs(["--limit", "5", "--write", "--trigger", "backfill"])).toThrow(/requires --manifest/);
    expect(parseArgs(["--limit", "5", "--write", "--trigger", "backfill", "--manifest", "m.json"])).toMatchObject({ write: true, manifest: "m.json" });
  });

  it("scopes rollback SQL to rows that still hold this run's value and are not under owner review", () => {
    const sql = rollbackSql([
      { id: "a", name: "A", status: "repaired", reason: null, source: "ats-board", logoUrl: "https://p/x.png", previousLogoUrl: "https://unavatar.io/a.com", sha256: "s", attempts: 1, nextAttemptAt: null },
      { id: "b", name: "B'Co", status: "missing", reason: "no-source", source: null, logoUrl: null, previousLogoUrl: "https://www.google.com/s2/favicons?domain=b.com", sha256: null, attempts: 1, nextAttemptAt: "x" },
      { id: "c", name: "C", status: "already-eligible", reason: null, source: null, logoUrl: "https://p/c.png", previousLogoUrl: "https://p/c.png", sha256: null, attempts: 0, nextAttemptAt: null },
    ]);
    expect(sql).toContain("SET logo_url = 'https://unavatar.io/a.com', logo_status = NULL WHERE id = 'a' AND logo_url IS NOT DISTINCT FROM 'https://p/x.png' AND NOT public.company_logo_blocked('a');");
    expect(sql).toContain("WHERE id = 'b' AND logo_url IS NOT DISTINCT FROM NULL AND NOT public.company_logo_blocked('b');");
    expect(sql).not.toContain("id = 'c'");
    expect(sql.trim().startsWith("-- Scoped rollback")).toBe(true);
  });
});

describe("manifest-scoped runs never touch other companies", () => {
  it("--manifest forces --verify 0 (the verification pass is unscoped)", () => {
    expect(parseArgs(["--limit", "5", "--manifest", "m.json"]).verify).toBe(0);
    expect(() => parseArgs(["--limit", "5", "--manifest", "m.json", "--verify", "25"])).toThrow(/--verify 0/);
    expect(parseArgs(["--limit", "5"]).verify).toBe(25); // the unscoped sweep keeps its own bounded verify
  });

  it("the printed reviewed write command keeps --manifest, --limit, --concurrency and --verify 0, and parses", () => {
    const cmd = reviewedWriteCommand(131, 4, "reports/logo-repair/manifest-x.json");
    for (const flag of ["--write", "--trigger backfill", "--limit 131", "--concurrency 4", "--verify 0", "--manifest reports/logo-repair/manifest-x.json"]) expect(cmd).toContain(flag);
    expect(parseArgs(cmd.split(" ").slice(3))).toMatchObject({ write: true, trigger: "backfill", limit: 131, concurrency: 4, verify: 0, manifest: "reports/logo-repair/manifest-x.json" });
    expect(reviewedWriteCommand(0, 2, "m.json")).toContain("--limit 1 "); // never an empty cap
  });
});

describe("the documented canary is manifest-bound", () => {
  const doc = fs.readFileSync("docs/company-logo-auto-repair-rollout.md", "utf8");
  const canary = doc.slice(doc.indexOf("3. **Canary write"), doc.indexOf("4. **Enable"));
  const workflow = fs.readFileSync(".github/workflows/company-logo-repair.yml", "utf8");

  it("offers only the reviewed manifest command, and warns that a workflow write is an unbound queue run", () => {
    expect(canary).toContain("--manifest <file> --limit <n> --concurrency <c> --verify 0");
    expect(canary).toMatch(/Do not use workflow mode `write` for a canary/);
    expect(canary).not.toMatch(/Run workflow, mode `write`/);
    expect(canary).not.toMatch(/trimmed to ~5/);
    // Why: the workflow's write passes no manifest, so the worker would claim the current queue head.
    expect(workflow).not.toMatch(/--manifest/);
  });

  it("the canary's own dry-run command parses as a read-only, bounded run", () => {
    expect(parseArgs(["--limit", "5", "--out", "reports/logo-repair/canary"])).toMatchObject({ write: false, limit: 5, manifest: null });
    // and the reviewed write it prints stays manifest-scoped with no verification pass
    const cmd = reviewedWriteCommand(5, 4, "reports/logo-repair/canary/manifest-x.json");
    expect(parseArgs(cmd.split(" ").slice(3))).toMatchObject({ write: true, limit: 5, verify: 0, manifest: "reports/logo-repair/canary/manifest-x.json" });
  });
});

describe("dry run makes zero external writes", () => {
  it("resolves and previews without any storage upload or database mutation", async () => {
    const writes: string[] = [];
    const deny = (what: string) => () => {
      writes.push(what);
      throw new Error(`dry run must not call ${what}`);
    };
    const q: any = { select: () => q, eq: () => q, is: () => q, neq: () => q, maybeSingle: async () => ({ data: null, error: null }) };
    const fake: any = {
      storage: { from: () => ({ upload: deny("storage.upload"), remove: deny("storage.remove") }) },
      from: () => ({ ...q, update: deny("update"), insert: deny("insert"), upsert: deny("upsert"), delete: deny("delete") }),
      rpc: deny("rpc"),
    };
    const deps = buildDeps(fake, "https://proj.supabase.co", new Set(), false, null);
    const out = await repairCompanyLogo(
      { id: "22222222-2222-4222-8222-222222222222", name: "Dryco", slug: "dryco", domain: "dry.co", careers_url: null, ats_type: null, logo_url: "https://unavatar.io/dry.co", logo_attempts: 0, claim_token: "dry-run" },
      {
        ...deps,
        resolve: async () => ({ imageUrl: "https://dry.co/icon.png", source: "homepage-icon", domain: "dry.co", buffer: makePng(64, 64, "dry-run-mark"), contentType: "image/png", ext: "png", width: 64, height: 64 }),
        jobsFor: async () => [],
        rejectedHashes: async () => new Set(),
        companiesSharingHash: async () => 0,
      }
    );
    expect(out.status).toBe("repaired"); // the plan only
    expect(writes).toEqual([]);
  });
});


describe("shared-hash lookup fails closed through real buildDeps", () => {
  for (const write of [true, false]) {
    it(`${write ? "write" : "dry-run"} withholds candidate and reports retryable query failure before upload`, async () => {
      const uploads: string[] = [];
      let failurePatch: any;
      const query: any = {
        select: () => query, eq: () => query, neq: () => query, is: () => query,
        then: (resolve: any) => resolve({ data: null, count: null, error: { message: "shared hash database unavailable" } }),
      };
      const fake: any = {
        storage: { from: () => ({ upload: async () => { uploads.push("upload"); return {error:null}; } }) },
        from: () => query,
      };
      const deps = buildDeps(fake, "https://proj.supabase.co", new Set(), write, null);
      const out = await repairCompanyLogo(
        { id: "22222222-2222-4222-8222-222222222222", name: "Acme", slug: "acme", domain: "acme.co", careers_url: null, ats_type: null, logo_url: null, logo_attempts: 0, claim_token: "lease" },
        { ...deps,
          resolve: async () => ({ imageUrl: "https://acme.co/icon.png", source: "homepage-icon", domain: "acme.co", buffer: makePng(64,64,"real-logo"), contentType: "image/png", ext: "png", width:64,height:64 }),
          jobsFor: async () => [], rejectedHashes: async () => new Set(),
          recordFailure: async (a) => { failurePatch=a; return true; },
        },
      );
      expect(out.status).toBe("failed");
      expect(out.reason).toContain(`shared-hash check unavailable (${write ? "write" : "dry-run"})`);
      expect(out.reason).toContain("shared-hash-check-error:");
      expect(out.logoUrl).toBeNull();
      expect(out.nextAttemptAt).not.toBeNull();
      expect(failurePatch.status).toBe("failed");
      expect(failurePatch.nextAttemptAt).toBeInstanceOf(Date);
      expect(uploads).toEqual([]);
    });
  }
});

describe("repair-company-logos --ids (dry-run preview of chosen companies)", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  it("accepts 1..20 UUIDs in a dry run with no verification pass", () => {
    const a = parseArgs(["--limit", "5", "--ids", `${A}, ${B.toUpperCase()},${A}`]);
    expect(a.ids).toEqual([A, B]);
    expect(a.write).toBe(false);
    expect(a.verify).toBe(0);
  });
  it("refuses write, manifest, a verify pass, bad ids and more than 20", () => {
    expect(() => parseArgs(["--limit", "5", "--write", "--ids", A])).toThrow(/dry-run only/);
    expect(() => parseArgs(["--limit", "5", "--manifest", "m.json", "--ids", A])).toThrow(/cannot be combined/);
    expect(() => parseArgs(["--limit", "5", "--verify", "5", "--ids", A])).toThrow(/--verify 0/);
    expect(() => parseArgs(["--limit", "5", "--ids", "not-a-uuid"])).toThrow(/UUIDs/);
    expect(() => parseArgs(["--limit", "5", "--ids", ""])).toThrow(/needs a value|UUIDs/);
    const many = Array.from({ length: 21 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`).join(",");
    expect(() => parseArgs(["--limit", "5", "--ids", many])).toThrow(/UUIDs/);
  });
  it("leaves ids null by default", () => {
    expect(parseArgs(["--limit", "5"]).ids).toBeNull();
  });
});
