/**
 * Which Server-Timing marks an anonymous request may see (23 Dec 2026).
 *
 * The rule that a guest gets one coarse total exists so a reader's request does not publish how the route is built. The
 * pool marks do not do that: `db`, `pool`, `strict`, the arm entries and `poolcache` name how the FEED was read for the
 * filters and the location that were asked for, and nothing about the person asking. They are what the location-shape
 * question needs, and what a guest could not see: measured 23 Dec, a guest response carried `total;dur` alone, so a slow
 * San Francisco page could not be attributed to an arm, a cache state or the deadline.
 *
 * The list lives here, not in the route, for two reasons. A route file may only export the route's own fields - exporting
 * this from there failed the production build on 22 Dec for the deadline constant - and the test that guards it has to
 * read the same list the route publishes from, or it is asserting against a copy.
 *
 * The test is a SUBSET check: every mark name in a guest response must be in this list. That fails when the gate is
 * reverted (the pool marks disappear) and it fails when someone publishes a new mark without adding it here, which is the
 * case that will actually happen. An absence check cannot do either: a guest request never generates the reader-only
 * names, so asserting they are missing passes whether the gate is open or closed.
 */
export const GUEST_PHASE_MARKS: ReadonlySet<string> = new Set([
  // Always published: the one coarse number every answer carries.
  "total",
  // The feed's read: the db stage, the pool phase and its cache state, and the arms that make the pool.
  "db", "pool", "strict", "windowed", "cheapprobe", "poolcache",
  "soloArm", "soloArmStart", "countryArm", "remoteArm", "remoteArmBounded", "armshedge",
]);

/** The mark's name, from a `name;dur=…` or `name;dur=…;desc="…"` entry. */
export function timingMarkName(entry: string): string {
  return String(entry ?? "").split(";")[0].trim();
}

/** The entries from a guest response that may be published. */
export function guestPhaseMarks(entries: string[]): string[] {
  return entries.filter((entry) => GUEST_PHASE_MARKS.has(timingMarkName(entry)));
}
