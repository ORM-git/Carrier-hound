import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { getFlagDefinition } from "@/lib/flags/flags";
import {
  fallbackTitleClause, fallbackWords, maybeUnionFallback, RETRIEVER_UNION_FLAG, unionRetrievers, unionSkipReason, type RetrieverRun,
} from "../retrieverUnion";

type Row = { id: string; posted_at?: string };
const r = (...ids: string[]): Row[] => ids.map((id) => ({ id, posted_at: "2026-11-01T00:00:00Z" }));
const ids = (e: { canonicalId: string }[]) => e.map((x) => x.canonicalId);

describe("row 66: union rules", () => {
  it("drops duplicates across retrievers by canonical id and keeps both retrievers as evidence", () => {
    const { entries } = unionRetrievers<Row>([{ id: "lexical", rows: r("a", "b") }, { id: "fallback_title_any_word", rows: r("b", "c") }], 10);
    expect(ids(entries)).toEqual(["a", "b", "c"]);
    expect(entries.find((e) => e.canonicalId === "b")!.retrievers).toEqual(["lexical", "fallback_title_any_word"]);
    expect(entries.find((e) => e.canonicalId === "c")!.retrievers).toEqual(["fallback_title_any_word"]);
  });
  it("numeric and string ids are the same canonical id", () => {
    const { entries } = unionRetrievers<{ id: unknown }>([{ id: "lexical", rows: [{ id: 7 }] }, { id: "fallback_title_any_word", rows: [{ id: "7" }] }], 10);
    expect(entries).toHaveLength(1);
  });
  it("stable order: lexical first in its own order, then fallback; input order of runs does not matter", () => {
    const lex: RetrieverRun<Row> = { id: "lexical", rows: r("z", "a") };
    const fb: RetrieverRun<Row> = { id: "fallback_title_any_word", rows: r("m", "b") };
    expect(ids(unionRetrievers([lex, fb], 10).entries)).toEqual(["z", "a", "m", "b"]);
    expect(ids(unionRetrievers([fb, lex], 10).entries)).toEqual(["z", "a", "m", "b"]);
  });
  it("ordering ties (same posted_at) keep each retriever's own rank, never re-sorted by id", () => {
    const { entries } = unionRetrievers<Row>([{ id: "fallback_title_any_word", rows: r("y", "x") }, { id: "lexical", rows: [] }], 10);
    expect(ids(entries)).toEqual(["y", "x"]);
  });
  it("one retriever failing falls back to the other, never an error", () => {
    const a = unionRetrievers<Row>([{ id: "lexical", rows: r("a") }, { id: "fallback_title_any_word", rows: null, error: "57014" }], 10);
    expect(ids(a.entries)).toEqual(["a"]);
    expect(a.evidence).toEqual([{ retriever: "lexical", status: "ok", returned: 1 }, { retriever: "fallback_title_any_word", status: "failed", returned: 0, reason: "57014" }]);
    const b = unionRetrievers<Row>([{ id: "lexical", rows: null }, { id: "fallback_title_any_word", rows: r("c") }], 10);
    expect(ids(b.entries)).toEqual(["c"]);
  });
  it("empty and both-failed give an empty union", () => {
    expect(unionRetrievers<Row>([{ id: "lexical", rows: [] }, { id: "fallback_title_any_word", rows: [] }], 10).entries).toEqual([]);
    expect(unionRetrievers<Row>([{ id: "lexical", rows: null }, { id: "fallback_title_any_word", rows: null }], 10).entries).toEqual([]);
  });
  it("cap, rows without an id, and a duplicate inside one retriever", () => {
    expect(ids(unionRetrievers<Row>([{ id: "lexical", rows: r("a", "b") }, { id: "fallback_title_any_word", rows: r("c", "d") }], 3).entries)).toEqual(["a", "b", "c"]);
    expect(unionRetrievers<Row>([{ id: "lexical", rows: r("a") }], 0).entries).toEqual([]);
    const odd = unionRetrievers<{ id?: unknown }>([{ id: "lexical", rows: [{ id: "a" }, {}, { id: "" }, { id: "a" }] }], 10);
    expect(ids(odd.entries)).toEqual(["a"]);
    expect(odd.entries[0].retrievers).toEqual(["lexical"]);
  });
});

describe("row 66: mutation tests", () => {
  const runs: RetrieverRun<Row>[] = [{ id: "lexical", rows: r("a", "b") }, { id: "fallback_title_any_word", rows: r("b", "c", "d") }];
  const expected = ["a", "b", "c"];
  const check = (out: string[]) => JSON.stringify(out) === JSON.stringify(expected);
  it("the real union passes the check", () => expect(check(ids(unionRetrievers(runs, 3).entries))).toBe(true));
  it("kills: no dedupe", () => expect(check(runs.flatMap((x) => x.rows!.map((y) => y.id)).slice(0, 3))).toBe(false));
  it("kills: fallback first", () => expect(check([...runs].reverse().flatMap((x) => x.rows!.map((y) => y.id)).filter((v, i, s) => s.indexOf(v) === i).slice(0, 3))).toBe(false));
  it("kills: no cap", () => expect(check(ids(unionRetrievers(runs, 99).entries))).toBe(false));
  it("kills: a failed retriever that wipes the union", () => {
    const real = unionRetrievers<Row>([{ id: "lexical", rows: r("a") }, { id: "fallback_title_any_word", rows: null }], 10);
    expect(ids(real.entries)).not.toEqual([]);
  });
});

describe("row 66: gate and fallback query", () => {
  const base = { cleanQuery: "senior rust engineer", page: 1, cursorParam: "", pageSize: 20, hasServiceKey: true, isEligibilityFilterActive: false, primaryCount: 3 };
  const sp = (s: string) => new URLSearchParams(s);
  it("runs only for short page 1 of a keyword-only multi-word search", () => {
    expect(unionSkipReason({ ...base, searchParams: sp("q=senior+rust+engineer&page=1&pageSize=20&sortBy=match") })).toBeNull();
    expect(unionSkipReason({ ...base, searchParams: sp("q=x&category=design") })).toBe("filter category active");
    expect(unionSkipReason({ ...base, searchParams: sp("q=x&category=all") })).toBeNull();
    expect(unionSkipReason({ ...base, page: 2, searchParams: sp("") })).toBe("not page 1");
    expect(unionSkipReason({ ...base, cursorParam: "c", searchParams: sp("") })).toBe("not page 1");
    expect(unionSkipReason({ ...base, primaryCount: 20, searchParams: sp("") })).toBe("primary filled the page");
    expect(unionSkipReason({ ...base, cleanQuery: "rust", searchParams: sp("") })).toBe("fewer than two query words");
    expect(unionSkipReason({ ...base, hasServiceKey: false, searchParams: sp("") })).toBe("no service key");
    expect(unionSkipReason({ ...base, isEligibilityFilterActive: true, searchParams: sp("") })).toBe("eligibility filter active");
  });
  it("fallback words: deduped, >= 3 chars (trigram-servable), at most 5; clause is title ILIKE any word", () => {
    expect(fallbackWords("Rust rust a go java kotlin swift scala ruby")).toEqual(["rust", "java", "kotlin", "swift", "scala"]);
    expect(unionSkipReason({ ...base, cleanQuery: "go ui rust", searchParams: sp("") })).toBe("fewer than two query words");
    expect(fallbackTitleClause(["rust", "go"])).toBe("title.ilike.%rust%,title.ilike.%go%");
  });
  it("OFF (any non-'true'): null and the DB client is never touched", async () => {
    for (const v of [undefined, "", "TRUE", "1"]) {
      const client = { from: vi.fn() };
      const out = await maybeUnionFallback<Row>({ ...base, env: () => v, searchParams: sp(""), rows: r("a"), client, table: "jobs", selectColumns: "*", sortByMatch: true });
      expect(out).toBeNull();
      expect(client.from).not.toHaveBeenCalled();
    }
  });
  it("ON: a throwing fallback keeps the primary (null = route rows untouched)", async () => {
    const client = { from: () => { throw new Error("boom"); } };
    const out = await maybeUnionFallback<Row>({ ...base, env: () => "true", searchParams: sp("q=senior+rust+engineer"), rows: r("a"), client, table: "jobs", selectColumns: "*", sortByMatch: true });
    expect(out).toBeNull();
  });
  it("flag registered server-side, default OFF", () => {
    expect(getFlagDefinition(RETRIEVER_UNION_FLAG)).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
  });
});

// ---- Scan guard: comments are stripped before matching (PR #983's guard matched text inside comments). ----
/** Removes // and /* *\/ comments while leaving string and template literals intact. */
function stripComments(src: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") { out += n ?? ""; i += 2; continue; }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; out += c; i++; continue; }
    if (c === "/" && n === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && n === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++; i += 2; continue; }
    out += c;
    i++;
  }
  return out;
}
const IMPORTS_UNION = /\bfrom\s+["'][^"']*\/retrieverUnion["']|\bimport\(\s*["'][^"']*\/retrieverUnion["']\s*\)/;
const importsUnion = (src: string) => IMPORTS_UNION.test(stripComments(src));
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? (f === "__tests__" || f === "node_modules" ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) ? [p] : [];
});

describe("row 66: scan guard (comments stripped first)", () => {
  it("comments never trip the guard; real imports do; strings with // survive", () => {
    expect(importsUnion('// import { x } from "@/lib/jobs/retrieverUnion";\nconst a = 1;')).toBe(false);
    expect(importsUnion('/* import { x } from "@/lib/jobs/retrieverUnion"; */')).toBe(false);
    expect(importsUnion('/**\n * from "@/lib/jobs/retrieverUnion"\n */')).toBe(false);
    expect(importsUnion('import { x } from "@/lib/jobs/retrieverUnion";')).toBe(true);
    expect(importsUnion('const m = await import("@/lib/jobs/retrieverUnion");')).toBe(true);
    expect(stripComments('const u = "https://x.test"; // c')).toBe('const u = "https://x.test"; ');
  });
  it("only the search route imports the union in src/ (no feed, ranking or filter path)", () => {
    const users = walk("src").filter((f) => importsUnion(readFileSync(f, "utf8"))).map((f) => f.replace(/\\/g, "/"));
    expect(users).toEqual(["src/app/api/jobs/search/route.ts"]);
  });
});
