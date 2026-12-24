/**
 * The decision half of scripts/reclassify-from-export.ts, kept pure so it can be tested without a database, a file
 * or a CLI.
 *
 * The one rule worth writing down: `other` IS a canonical category slug. A hold that means "we do not know what this
 * job is" therefore cannot be expressed as "the new answer is in CANONICAL_CATEGORIES" - that reads true for `other`
 * and would write exactly the rows the hold was meant to stop, while reporting that it held them.
 */
import { CANONICAL_CATEGORIES } from "@/lib/taxonomy";

export type ReclassRow = { id: string; title?: string | null; tags?: string[] | null; category?: string | null };
export type Move = { id: string; from: string; to: string; title: string };

/** Canonical slugs that name an occupation, which excludes `other`: a bucket that says "unknown" is not a category. */
export const NAMED_SLUGS: ReadonlySet<string> = new Set(
  CANONICAL_CATEGORIES.map((c) => c.slug).filter((slug) => slug !== "other")
);

export function isNamedCategory(slug: string): boolean {
  return NAMED_SLUGS.has(slug);
}

export interface PlanOptions {
  from?: string | null;
  to?: string | null;
  onlyNamed?: boolean;
  classify: (title: string, tags: string[]) => string;
}

export interface Plan {
  moves: Move[];
  pairs: Map<string, number>;
  unchanged: number;
  noTitle: number;
  held: number;
  intoOther: number;
  intoNamed: number;
}

export function planMoves(rows: ReclassRow[], opts: PlanOptions): Plan {
  const pairs = new Map<string, number>();
  const moves: Move[] = [];
  let unchanged = 0;
  let noTitle = 0;
  let held = 0;
  for (const r of rows) {
    const stored = (r.category ?? "").trim();
    if (opts.from && stored !== opts.from) continue;
    const title = (r.title ?? "").trim();
    if (!title) {
      noTitle += 1;
      continue;
    }
    const next = opts.classify(title, Array.isArray(r.tags) ? r.tags : []);
    if (opts.to && next !== opts.to) continue;
    if (next === stored) {
      unchanged += 1;
      continue;
    }
    if (opts.onlyNamed && !isNamedCategory(next)) {
      held += 1;
      continue;
    }
    const key = `${stored} -> ${next}`;
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
    moves.push({ id: r.id, from: stored, to: next, title });
  }
  const intoOther = moves.filter((m) => m.to === "other").length;
  return { moves, pairs, unchanged, noTitle, held, intoOther, intoNamed: moves.length - intoOther };
}
