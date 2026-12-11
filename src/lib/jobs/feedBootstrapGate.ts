// The page-1 request waits for the session and for the inputs the request itself carries (the resume profile and
// the saved preferences), so the first call is the personalized one rather than a guest call that gets aborted and
// repeated (owner P0 6 Dec). Those are separate Supabase round trips and none of them is bounded, so on a cold
// start one slow read held the request with nothing in flight: 11 Dec, 83s to the first card on a fresh deploy.
// The gate opens when the context settles, or on this deadline once the session is known, whichever comes first.
// A context that lands after the deadline changes the query key and re-keys the feed once.
export const FEED_BOOTSTRAP_GATE_MS = 3000;
