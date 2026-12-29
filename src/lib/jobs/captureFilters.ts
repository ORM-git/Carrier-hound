// LOCAL PREP ONLY (row 69). Records the REAL route filter code into a jsonb AST for the capture RPC. Unknown builder methods or
// grammar throw (fail closed): an unsupported clause is never silently dropped.
export type FilterNode =
  | { and: FilterNode[] }
  | { or: FilterNode[] }
  /** An `in.(...)` list, kept as its own shape so the AST round-trips to the clause it came from (29 Dec 2026). */
  | { col: string; op: "in"; vals: string[]; not?: boolean }
  | { col: string; op: string; not?: boolean; val?: unknown; quoted?: boolean };
const OPS = ["eq", "neq", "ilike", "imatch", "is", "gte", "lt", "lte"];
const splitTop = (s: string): string[] => { const out: string[] = []; let d = 0, cur = "", q = false;
  for (const ch of s) { if (ch === '"') q = !q; if (!q && ch === "(") d++; if (!q && ch === ")") d--; if (!q && d === 0 && ch === ",") { out.push(cur); cur = ""; } else cur += ch; }
  if (d !== 0 || q) throw new Error("unbalanced filter expression");
  out.push(cur); return out; };
const unq = (v: string) => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v);
/** Narrowing helper: the list node, so serialize can read `vals` without widening the union. */
const isInNode = (n: FilterNode): n is { col: string; op: "in"; vals: string[]; not?: boolean } =>
  "col" in n && (n as { op?: string }).op === "in";

export function parseOrClause(expr: string): FilterNode {
  const term = (t: string): FilterNode => {
    const g = /^(and|or)\(([\s\S]*)\)$/.exec(t);
    if (g) return (g[1] === "and" ? { and: splitTop(g[2]).map(term) } : { or: splitTop(g[2]).map(term) }) as FilterNode;
    // `in.(a,b,c)` and `not.in.(a,b,c)`: PostgREST's list form, emitted by the country clauses (the picked codes plus
    // the remote-anywhere sentinel) and by the remote arm's no-known-country set. It reached this parser only when the
    // arm landed (29 Dec 2026), and the builder threw on it - a filter the builder refuses is a feed that throws for a
    // reader, so the parser learns the term rather than the clause being bent to fit the parser. Its own node shape
    // keeps serialize() able to reproduce the exact string the builder was handed.
    const inM = /^([a-z_]+)\.(not\.)?in\.\(([\s\S]*)\)$/.exec(t);
    if (inM) return { col: inM[1], op: "in", vals: splitTop(inM[3]).map((v) => unq(v.trim())), not: !!inM[2] };
    const m = new RegExp(`^([a-z_]+)\\.(not\\.)?(${OPS.join("|")})\\.([\\s\\S]*)$`, "").exec(t);
    if (!m) throw new Error("unsupported filter term");
    if (m[3] === "is") { if (m[4] !== "null") throw new Error("is non-null"); return { col: m[1], op: "is_null", not: !!m[2] }; }
    const quoted = m[4].startsWith('"') && m[4].endsWith('"'); return { col: m[1], op: m[3], not: !!m[2], val: unq(m[4]), ...(quoted ? { quoted } : {}) };
  };
  return { or: splitTop(expr).map(term) };
}
/** Canonical PostgREST or-string for a node (round-trip check of the parser, independent of SQL). */
export function serialize(n: FilterNode, top = true): string {
  if ("or" in n) { const j = n.or.map((x) => serialize(x, false)).join(","); return top ? j : `or(${j})`; }
  if ("and" in n) return `and(${n.and.map((x) => serialize(x, false)).join(",")})`;
  if (isInNode(n)) return `${n.col}.${n.not ? "not." : ""}in.(${n.vals.join(",")})`;
  const op = n.op === "is_null" ? "is" : n.op; const val = n.op === "is_null" ? "null" : n.quoted ? `"${n.val}"` : String(n.val);
  return `${n.col}.${n.not ? "not." : ""}${op}.${val}`;
}
export function recorder() {
  const nodes: FilterNode[] = []; const raw: string[] = [];
  const impl: Record<string, (...a: any[]) => void> = {
    or: (e: string) => { raw.push(e); nodes.push(parseOrClause(e)); },
    eq: (c, v) => nodes.push({ col: c, op: "eq", val: v }),
    ilike: (c, v) => nodes.push({ col: c, op: "ilike", val: v }),
    in: (c, vs: unknown[]) => nodes.push({ or: vs.map((v) => ({ col: c, op: "eq", val: v })) }),
    not: (c, op, v) => { if (!OPS.includes(op)) throw new Error("unsupported not op"); nodes.push(v === null ? { col: c, op: "is_null", not: true } : { col: c, op, not: true, val: v }); },
    filter: (c, op, v) => { if (!OPS.includes(op)) throw new Error("unsupported filter op"); nodes.push({ col: c, op, val: v }); },
    gte: (c, v) => nodes.push({ col: c, op: "gte", val: v }),
  };
  const q: any = new Proxy({}, { get: (_t, k: string) => { if (!(k in impl)) throw new Error(`unsupported query method: ${String(k)}`); return (...a: any[]) => { impl[k](...a); return q; }; } });
  return { q, ast: (): FilterNode => ({ and: nodes }), raw: () => raw };
}
