type OrderedRow = { id: string; posted_at?: string | null };
type ReadResult<T, E> = { data: T[] | null; error: E | null };

// Compare timestamptz values, not their text. Date keeps milliseconds; the extra digits preserve PostgreSQL's
// microsecond tie-break even if the serializer varies the number of fractional digits or the timezone offset.
function timestampKey(value: string): [number, number] {
  const fraction = /\.(\d+)(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.exec(value)?.[1] ?? "";
  return [Date.parse(value), Number(fraction.padEnd(6, "0").slice(3, 6))];
}

export function compareCountryPoolRows(a: OrderedRow, b: OrderedRow): number {
  const ap = a.posted_at ?? null;
  const bp = b.posted_at ?? null;
  if (ap !== bp) {
    if (ap === null) return 1;
    if (bp === null) return -1;
    const [am, au] = timestampKey(ap);
    const [bm, bu] = timestampKey(bp);
    if (am !== bm) return bm - am;
    if (au !== bu) return bu - au;
  }
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** Additional rows needed from each disjoint, SQL-ordered slice. Short initial reads are already exhausted. */
export function countrySliceRefillLimits<T extends OrderedRow>(prefixes: readonly T[][], initial: number, limit: number): number[] {
  return prefixes.map((rows, i) => {
    if (rows.length < initial || rows.length >= limit) return 0;
    const boundary = rows[rows.length - 1];
    const knownOtherRowsAhead = prefixes.reduce((n, others, index) => index === i ? n :
      n + others.filter((row) => compareCountryPoolRows(row, boundary) < 0).length, 0);
    // Every unseen member of this slice comes after its boundary and those known rows from other slices. Therefore
    // nothing deeper than limit - knownOtherRowsAhead in this slice can be among the global winners. An exhausted
    // slice need not contribute a fixed quota. All 1,000 winners may come from just one slice.
    return Math.max(0, limit - knownOtherRowsAhead - rows.length);
  });
}

export async function readCountryPoolSlices<S, T extends OrderedRow, E>(
  slices: readonly S[],
  limit: number,
  read: (slice: S, take: number, after?: T) => PromiseLike<ReadResult<T, E>>,
): Promise<ReadResult<T, E>> {
  if (limit <= 0 || slices.length === 0) return { data: [], error: null };
  const initial = Math.ceil(limit / slices.length);
  const first = await Promise.all(slices.map((slice) => read(slice, initial)));
  const firstError = first.find((result) => result.error)?.error;
  if (firstError) return { data: null, error: firstError };
  const prefixes = first.map((result) => result.data ?? []);
  const limits = countrySliceRefillLimits(prefixes, initial, limit);
  const rest = await Promise.all(slices.map((slice, i) => limits[i] > 0
    ? read(slice, limits[i], prefixes[i][prefixes[i].length - 1])
    : null));
  const restError = rest.find((result) => result?.error)?.error;
  if (restError) return { data: null, error: restError };
  const rows = prefixes.flatMap((prefix, i) => [...prefix, ...(rest[i]?.data ?? [])]);
  return { data: rows.sort(compareCountryPoolRows).slice(0, limit), error: null };
}
