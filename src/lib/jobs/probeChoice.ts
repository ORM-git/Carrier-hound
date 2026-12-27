/**
 * Whether the indexed probe served the page on its own.
 *
 * The decision the route makes after the probe: a probe that returns at least the rows this page needs means the full
 * predicate below is never read. It is exported so that decision can be tested without a clock - the route-level test
 * that used to cover it could only see which read happened last, and measured the machine as much as the behaviour.
 */
export function probeFillsThePage(probeRowCount: number, neededRows: number): boolean {
  return probeRowCount >= neededRows;
}
