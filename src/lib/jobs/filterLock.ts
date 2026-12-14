/**
 * Owner, 14 Dec (guest demo funnel): for a guest or Free reader the category filter is the only filter that works.
 * Country, level, job type, work model, date posted, experience, company, salary, source and the All Filters sheet
 * are locked, and a tap on a locked one opens the paywall.
 *
 * The lock is one product decision in one place, because the same rule has to hold on every width: the desktop
 * filter bar, the phone video sheet and the 640-767px sheet all read this answer, so they cannot drift apart and
 * offer a filter on one screen that the paywall hides on another.
 *
 * A locked control is a real button that opens the paywall, never a disabled control. The owner's complaint about
 * the old shape was exactly that: the control drew a lock and then ignored the tap, which reads as a broken page
 * rather than as a paid feature.
 */
export const FREE_READER_CATEGORY_ONLY = true;

/**
 * True when the filters other than category are locked for this reader.
 *
 * Locked only once the plan is known. While the billing answer is still in flight the controls stay as they are,
 * the same rule the company chip and Hidden Jobs already follow: a lock that unlocks by itself a second later is
 * its own wrong claim, and it is the kind of thing that gets screenshotted as a bug.
 */
export function filtersLocked(isPro: boolean, planUnknown = false): boolean {
  return FREE_READER_CATEGORY_ONLY && !isPro && !planUnknown;
}
