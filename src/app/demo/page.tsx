/**
 * /demo - the guest demo funnel's own public address.
 *
 * Owner, 14 Dec: the landing's "View jobs" sends a guest into the demo instead of a sign-up wall, and /jobs itself
 * stays behind a session ("login jaroori he", 13 Dec). So the funnel gets a public route of its own that renders the
 * jobs page: one page, one feed, one set of cards - the funnel is the shell around it, not a copy.
 *
 * A page's default export cannot declare props, so this route re-exports the page and the page reads its own mode
 * from the path (/demo). That is what the build rejected on the first attempt.
 */
export { default } from "@/app/jobs/page";
