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
export function negateLeaf(item: string, nullableColumn?: (column: string) => boolean): string | null {
  const m = item.match(/^([A-Za-z_][A-Za-z0-9_]*)\.(not\.)?([A-Za-z]+)\.([\s\S]*)$/);
  if (!m) return null;
  const [, column, negated, operator, value] = m;
  const negatedLeaf = `${column}.${negated ? "" : "not."}${operator}.${value}`;
  // A NULL column never satisfies `col.op.value`: SQL three-valued logic makes it UNKNOWN, so the strict read drops the
  // row. A complement written as a bare `not` makes it UNKNOWN again and drops the row a second time, which is how a
  // row with no location, job type or category sat in neither the strict set nor the rung that relaxes that dimension
  // and was never served at all. The date dimension already states this by hand (route.ts: the older arm ORs
  // posted_at.is.null in); this is the same rule for every leaf, and the caller says which columns can be NULL.
  // A leaf that already asks `is null` is its own complement and needs no arm: `not.is.null` OR `is.null` is a
  // tautology, and a tautologous complement does not serve a missing row - it re-serves every row the strict read
  // already served, which is the mirror bug (a row in both sets) of the one above. The work-model clause carries two
  // such leaves (location.is.null, remote_scope.is.null), so this guard is what makes that tree safe to complement.
  if (operator === "is") return negatedLeaf;
  return nullableColumn && nullableColumn(column) ? `or(${negatedLeaf},${column}.is.null)` : negatedLeaf;
}

/** NOT(or(a,b)) = and(NOT a, NOT b), and the mirror for an and-node. Recursive, so nesting is preserved. */
export function negateTree(item: string, nullableColumn?: (column: string) => boolean): string | null {
  const leaf = negateLeaf(item, nullableColumn);
  if (leaf) return leaf;
  const m = item.match(/^(and|or)\(([\s\S]*)\)$/);
  if (!m) return null;
  const kids = splitClause(m[2]).map((kid) => negateTree(kid, nullableColumn));
  if (kids.some((k) => k === null)) return null;
  const flipped = m[1] === "and" ? "or" : "and";
  const body = (kids as string[]).join(",");
  return kids.length === 1 ? (kids[0] as string) : `${flipped}(${body})`;
}

/** The complement of an or-list clause (what `.or()` takes), as the argument for one more `.or()`. */
export function negateClause(clause: string, nullableColumn?: (column: string) => boolean): string | null {
  const negated = splitClause(clause).map((item) => negateTree(item, nullableColumn));
  if (negated.length === 0 || negated.some((k) => k === null)) return null;
  const items = negated as string[];
  if (items.length > 1) return `and(${items.join(",")})`;
  const only = items[0];
  // One item that is itself an or-node (a positive and-clause, or a leaf wrapped for its NULL arm) goes back to the
  // caller as its own list: `.or("or(a,b)")` and `.or("a,b")` mean the same thing, and the flatter form is the one
  // every other clause in this route is written in.
  // Only when a NULL arm was requested: without one this function's output must stay byte-identical to what every
  // existing caller already gets (countries.ts, jobFilters.ts and the demo corpus all compose it into their own reads).
  const unwrapped = nullableColumn ? only.match(/^or\(([\s\S]*)\)$/) : null;
  return unwrapped ? unwrapped[1] : only;
}
