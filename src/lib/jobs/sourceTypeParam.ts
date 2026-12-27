/**
 * The Job Source filter's value set, and one parse rule for every route that accepts it.
 *
 * The drawer and the phone sheet offer exactly three: Direct Portals (ats), Employer Career Pages
 * (direct), Aggregated Feeds (aggregator). Anything else is a caller's mistake, not a search: before
 * this, an unknown value fell through to `source_type = <value>` in the recommended route (a clean
 * 200 with zero rows, indistinguishable from "nothing matches") and to a raw substring OR in the
 * search route. Both are silent lies, so both routes now answer 400 the way an unknown category
 * already does.
 */
export const SOURCE_TYPE_VALUES = ["ats", "direct", "aggregator"] as const;
export type SourceTypeValue = (typeof SOURCE_TYPE_VALUES)[number];

export type SourceTypeParse =
  | { kind: "none" }
  | { kind: "ok"; value: SourceTypeValue }
  | { kind: "unknown"; raw: string };

export function parseSourceTypeParam(raw: string | null | undefined): SourceTypeParse {
  const value = (raw || "").trim().toLowerCase();
  if (!value || value === "all") return { kind: "none" };
  return (SOURCE_TYPE_VALUES as readonly string[]).includes(value)
    ? { kind: "ok", value: value as SourceTypeValue }
    : { kind: "unknown", raw: value };
}
