/**
 * Where a confirmed payment sends the reader next.
 *
 * The apply flow reaches the payment screen as /pricing?next=<job path>, so paying takes the reader back to the
 * job they were applying to instead of the top of the pricing page. That value arrives in a query string, and
 * checkout ends with `window.location.href = target`, so anything that is not a path on this site is refused
 * here: a bare "/pricing" is the safe default, never an address the query string chose.
 */
export function safeInternalPath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const path = raw.trim();
  if (!path || path.length > 512) return null;
  // Same-site only. "//host" and "/\\host" are read as protocol-relative by browsers, and a backslash
  // anywhere is normalised to a slash by some of them, so both are refused outright.
  if (!path.startsWith("/")) return null;
  if (path.startsWith("//") || path.includes("\\")) return null;
  // Whitespace and control characters can smuggle a different target past a reader looking at the link.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s]/.test(path)) return null;
  return path;
}
