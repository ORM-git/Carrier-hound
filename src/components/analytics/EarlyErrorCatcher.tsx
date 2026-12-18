/**
 * The earliest error catcher, loaded from the document head before the app bundle.
 *
 * Owner, 18 Dec 2026: our only client error reporter loads on idle, so the failures that stop a page loading are exactly
 * the ones no client can report - which is why the landing read came back with zero errors. The handler lives in
 * `public/early-errors.js` and is referenced here rather than inlined: the repo's XSS guard bans raw-HTML injection
 * across src/, and a same-origin script file needs no exemption from it.
 *
 * `defer` is deliberately absent so it runs while the head is parsed, before the bundle. It is a few hundred bytes, has
 * no dependencies, and touches nothing on the page.
 */
export default function EarlyErrorCatcher() {
  return <script src="/early-errors.js" />;
}
