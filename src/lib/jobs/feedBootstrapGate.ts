// The page-1 request waits for the session and for the inputs the request itself carries (the resume profile and
// the saved preferences), so the first call is the personalized one rather than a guest call that gets aborted and
// repeated (owner P0 6 Dec). Those are separate Supabase round trips and none of them is bounded, so on a cold
// start one slow read held the request with nothing in flight: 11 Dec, 83s to the first card on a fresh deploy.
// The gate opens when the context settles, or on this deadline once the session is known, whichever comes first.
// A context that lands after the deadline changes the query key and re-keys the feed once.
export const FEED_BOOTSTRAP_GATE_MS = 3000;

/**
 * How long the first page waits for the tier once the preferences are in, and no longer.
 *
 * The tier must not gate the first page (#1528, 11 Dec): a stalled billing read cannot be allowed to hold the feed.
 * It must not be ignored either. Both routes resolve entitlement on the server, but the client's answer decides what
 * the request says about the reader, and the query key deliberately excludes the tier, so a page-1 request issued
 * before the tier lands goes out as a free reader's and is never re-keyed - a late tier only unlocks the rows already
 * on screen (Row 38). Racing the tier for a quarter of a second makes that first request deterministic: on live the
 * tier lands first anyway (240-669ms against the preferences' 633-959ms), so the race is normally already won, and a
 * tier that never answers costs the first page 250ms rather than holding it.
 */
export const TIER_SETTLE_RACE_MS = 250;

/**
 * The stall ceiling. The feed can sit on skeletons with nothing behind it for as long as its page-1 call takes:
 * measured 11 Dec on a signed-in profile, first card at 10.4s and at 22.0s, and a hung fetch leaves no
 * resource-timing entry at all, so the page is indistinguishable from one that is still loading. Nothing else on
 * the page bounds that - the gate deadlines above bound the reads that run BEFORE the request, not the request
 * itself. Past this ceiling the feed shows the honest error card (which carries Retry) instead of skeletons that
 * never resolve. It is deliberately above every slow-but-working load measured (22s worst), so a slow page is
 * still allowed to finish and paint.
 */
export const FEED_STALL_DEADLINE_MS = 30000;

/**
 * How long a small control may keep saying "checking" / "loading" before it settles on its unavailable sentence.
 * Owner, 14 Dec: no surface may sit in a loading state indefinitely. Four seconds is past a slow read on the
 * phone and well before a reader gives up on the control.
 */
export const SETTLE_BOUND_MS = 4000;
