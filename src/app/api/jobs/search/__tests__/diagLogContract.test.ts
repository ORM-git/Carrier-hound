import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The ?diag=1 line is the only instrument the feed work has: a load is run and the shape is read off it. A refactor
// that quietly drops the gate, a field, or the shape tracker would make the next load silent instead of wrong, which
// is worse than an error. This pins all three.
const SRC = readFileSync(resolve(__dirname, "../route.ts"), "utf8");

// The flag's state could not be read from outside (26 Dec 2026): the Cloudflare token cannot enumerate the account, the
// account id is a write-only secret, and the runbook said OFF while a live response said `relation-bounded` - a shape
// only reachable with the flag on. The response now carries the answer as `skipverified;desc="on"|"off"`, recorded from
// the value the handler actually acted on, so the mark cannot drift from the behaviour it describes.
describe("/api/jobs/search skip-verified mark", () => {
  it("emits the flag's resolved value as its own timing mark", () => {
    expect(SRC).toContain('appendServerTiming(res, "skipverified", 0, timing.skipVerifiedFirst)');
  });

  it("records the value the skip itself used, not a second read of the flag", () => {
    expect(SRC).toContain("const skipVerifiedFirstOn = searchSkipVerifiedFirstEnabled(getRuntimeEnv(SEARCH_SKIP_VERIFIED_FIRST_FLAG, cfEnv));");
    expect(SRC).toContain('dbTiming.skipVerifiedFirst = skipVerifiedFirstOn ? "on" : "off";');
    expect(SRC).toContain("flagOn: skipVerifiedFirstOn,");
  });
});

// The connection span (26 Dec 2026). This route had no `net` mark while the recommended route had one, and this is the
// route with the measured cold-read 503s, so the span nobody could see sat where the failures were.
describe("/api/jobs/search net marks", () => {
  // 28 Dec 2026: these two cells pinned the exact call shape and broke when the marks gained a name - the property they
  // name ("every PostgREST call is timed, and the marks reach the header in call order") was untouched. They are written
  // against the property now: the client is built with a callback that receives a duration AND a label, the callback
  // collects both, and the header emitter passes the label as the mark's description. What a source check cannot prove is
  // that the callback fires - `netCallLabel.test.ts` proves the naming, and the live header proves the emission.
  it("times every PostgREST call where the client is built, and takes its name", () => {
    expect(SRC).toMatch(/getSupabaseAdminClient\(cfEnv, true, \{\s*onNet: \(ms: number, label\?: string\)/);
    expect(SRC).toContain("netDurations.push({ ms, label: label ?? \"other\" })");
  });

  it("emits them in call order, gated on the same header the recommended route uses", () => {
    expect(SRC).toContain('(req.headers.get("x-cm-timing") || "").trim().toLowerCase() === "full"');
    expect(SRC).toMatch(/appendServerTiming\(res, `net\$\{i \+ 1\}`, Math\.round\(call\.ms\), call\.label\)/);
  });
});

describe("/api/jobs/search diag line", () => {
  it("is gated on the diag param, so a normal load writes nothing", () => {
    expect(SRC).toContain('if (searchParams.get("diag") === "1") {');
  });

  it("reports the facts the run needs to be read: params, key, pro, table, shape, ids", () => {
    const start = SRC.indexOf('if (searchParams.get("diag") === "1") {');
    const body = SRC.slice(start, SRC.indexOf("\n    }\n", start));
    for (const field of [
      "salaryMin:",
      "salaryMinCurrency:",
      "company:",
      "sourceType:",
      "cursor: Boolean(cursorParam)",
      "hasServiceKey,",
      "isPro: Boolean(isPro),",
      "targetTable,",
      "queryShape,",
      "ids: rows.map",
    ]) {
      expect(body).toContain(field);
    }
  });


  it("answers only to the signed-in owner: the block runs inside the owner check", () => {
    const start = SRC.indexOf('if (searchParams.get("diag") === "1") {');
    const block = SRC.slice(start, SRC.indexOf("\n    }\n", start));
    expect(block).toContain("verifyAdminSession(req)");
    expect(block).toContain("if (diagSession?.isAdmin) {");
    // The facts and the header both sit inside that check, so an anonymous caller gets neither.
    expect(block.indexOf("verifyAdminSession(req)")).toBeLessThan(block.indexOf("log.info(\"[jobs/search] feed shape\""));
  });

  it("echoes the same facts as a response header, so a load reads without log access", () => {
    expect(SRC).toContain('let diagHeader: string | null = null;');
    // The header is the same object as the log, URI-encoded for header safety; the round-trip is what it means.
    expect(SRC).toContain("diagHeader = encodeURIComponent(JSON.stringify(diagFacts));");
    expect(SRC).toContain('...(diagHeader ? { "X-Jobs-Diag": diagHeader } : {}),');
    // the log and the header must be the same object, not two lists that can drift
    expect(SRC).toContain('log.info("[jobs/search] feed shape", diagFacts);');
  });

  it("keeps the header ASCII-only, so a non-Latin1 query cannot 500 the instrument", () => {
    expect(SRC).toContain("diagHeader = encodeURIComponent(JSON.stringify(diagFacts));");
    const facts = { q: "इंजीनियर", salaryMinCurrency: "INR" };
    const value = encodeURIComponent(JSON.stringify(facts));
    expect(/^[\x20-\x7E]*$/.test(value)).toBe(true);
    expect(JSON.parse(decodeURIComponent(value))).toEqual(facts);
  });

  it("reports the alias spellings the route also accepts", () => {
    expect(SRC).toContain('searchParams.get("q") ?? searchParams.get("search")');
    expect(SRC).toContain('searchParams.get("salaryMin") ?? searchParams.get("salary_min")');
    expect(SRC).toContain('searchParams.get("sourceType") ?? searchParams.get("source_type")');
  });

  // Five since 22 Dec 2026: the id-first hydrate is its own shape, because it is its own statement and the one a
  // reader could not see before (a `reads=2` page with no way to tell the second read was a lookup by id).
  // Six since 26 Dec: `relation-bounded` is the job-function relation ordering and limiting inside SQL, where the
  // outer ORDER BY / LIMIT / RANGE stands down because the function already did both. It is its own shape for the same
  // reason as the hydrate - the page is served by a statement the diag log could not otherwise name.
  it("tracks every query shape, each with its own label", () => {
    // These cells assert on ASSIGNMENTS, and prose that quotes an assignment is not one: a doc comment explaining
    // `queryShape = "relation-bounded"` counted as a seventh shape and failed this cell while the route was correct
    // (26 Dec 2026). So `//` lines and the lines of a block comment are dropped before matching - keep that step, and
    // keep it here, or the next comment that names a shape breaks a cell about behaviour.
    const SRC_CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => {
        const trimmed = line.trim();
        return !trimmed.startsWith("//") && !trimmed.startsWith("*");
      })
      .join("\n");
    const labels = Array.from(SRC_CODE.matchAll(/queryShape = "([a-z0-9-]+)"/g))
      .map((m) => m[1])
      .filter((l) => l !== "unset");
    expect(new Set(labels)).toEqual(
      new Set([
        "multi-word-limit-200",
        "keyset-cursor",
        "offset-range",
        "page-1-keyset",
        "hydrate-by-id",
        "relation-bounded",
      ])
    );
    expect(labels.length).toBe(6);
  });
});
