/**
 * The exact complement of a PostgREST logic tree - one implementation, because two would drift.
 *
 * Owner, 16 Dec, via main: a relaxed rung's rows are the rows that match the relaxed filter and do NOT match the strict
 * one, so the feed's own ladder depends on negating exactly the clause the strict pool applies. A negation that is
 * subtly wrong is a list that ends early or repeats, which are the two defects the ladder work removed.
 *
 * De Morgan, never `.not("or", clause)`: that call writes `or=not.<clause>`, which negates only the FIRST item of a
 * disjunction and leaves the rest positive - a filter that looks right in a diff and admits exactly the rows it was
 * meant to exclude.
 *
 * Null means an item is a shape this cannot complement; the caller then leaves its read as it was rather than excluding
 * the wrong rows.
 */

/** Top-level items of a PostgREST logic-tree clause, ignoring commas inside a nested node. */
export function splitClause(clause: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of clause) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** `col.op.value` -> `col.not.op.value` (and back). Null when the item is a tree, not a leaf. */
export function negateLeaf(item: string): string | null {
  const m = item.match(/^([A-Za-z_][A-Za-z0-9_]*)\.(not\.)?([A-Za-z]+)\.([\s\S]*)$/);
  if (!m) return null;
  const [, column, negated, operator, value] = m;
  return `${column}.${negated ? "" : "not."}${operator}.${value}`;
}

/** NOT(or(a,b)) = and(NOT a, NOT b), and the mirror for an and-node. Recursive, so nesting is preserved. */
export function negateTree(item: string): string | null {
  const leaf = negateLeaf(item);
  if (leaf) return leaf;
  const m = item.match(/^(and|or)\(([\s\S]*)\)$/);
  if (!m) return null;
  const kids = splitClause(m[2]).map(negateTree);
  if (kids.some((k) => k === null)) return null;
  const flipped = m[1] === "and" ? "or" : "and";
  const body = (kids as string[]).join(",");
  return kids.length === 1 ? (kids[0] as string) : `${flipped}(${body})`;
}

/** The complement of an or-list clause (what `.or()` takes), as the argument for one more `.or()`. */
export function negateClause(clause: string): string | null {
  const negated = splitClause(clause).map(negateTree);
  if (negated.length === 0 || negated.some((k) => k === null)) return null;
  const items = negated as string[];
  return items.length === 1 ? items[0] : `and(${items.join(",")})`;
}
