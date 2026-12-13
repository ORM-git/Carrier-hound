/**
 * The three parts that explain a score, and only those.
 *
 * Owner, 13 Dec, verbatim: "Score dikhaoo sabka dikhao ... sabka 6 ka 6 mat dikhaoo. only 3 dikhao overall jitna ata
 * he and baki 3 jisme jyada hoane" - the panel shows the overall score and the THREE parts that contributed most to
 * it, not every part the breakdown carries. A part that contributed nothing is never one of the three: three zeros
 * explain nothing, which is exactly why the all-zero case keeps the basis sentence instead of three empty bars.
 *
 * Ordering is by contribution, so the three named parts are the ones that actually moved this row's number. Ties keep
 * the breakdown's own order (Array.prototype.sort is stable), so the same row always names the same three.
 */
export function topContributionParts<T extends { value: number | null | undefined }>(parts: T[], count = 3): T[] {
  return parts
    .filter((part) => typeof part.value === "number" && Number.isFinite(part.value) && (part.value as number) > 0)
    .sort((a, b) => (b.value as number) - (a.value as number))
    .slice(0, count);
}
