/** PostgREST answers an offset past the end of a result set with 416 / PGRST103. That is an empty page, not a failure. */
export function isRangePastEndError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const err = e as { code?: unknown; message?: unknown };
  const msg = String(err.message || "").toLowerCase();
  return String(err.code) === "PGRST103" || msg.includes("range not satisfiable");
}
