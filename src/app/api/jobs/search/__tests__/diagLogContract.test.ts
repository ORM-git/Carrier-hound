import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The ?diag=1 line is the only instrument the feed work has: a load is run and the shape is read off it. A refactor
// that quietly drops the gate, a field, or the shape tracker would make the next load silent instead of wrong, which
// is worse than an error. This pins all three.
const SRC = readFileSync(resolve(__dirname, "../route.ts"), "utf8");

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

  it("tracks all four query shapes, each with its own label", () => {
    const labels = Array.from(SRC.matchAll(/queryShape = "([a-z0-9-]+)"/g))
      .map((m) => m[1])
      .filter((l) => l !== "unset");
    // "salary-probe" is the fifth shape (#1674): a request whose salary filter matched nothing, where the existence
    // probe answered and the ordered page query was never issued. It is reported because it is what the diag line has
    // to say for that request - "unset" would claim no query ran at all.
    expect(new Set(labels)).toEqual(
      new Set(["multi-word-limit-200", "keyset-cursor", "offset-range", "page-1-keyset", "salary-probe"])
    );
    expect(labels.length).toBe(5);
  });
});
