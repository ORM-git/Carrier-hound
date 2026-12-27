/**
 * The log payload for a route's outer catch.
 *
 * A 500 whose body says only "Internal server error" is the right answer to the reader - it leaks nothing - but it
 * leaves whoever reads the Worker tail with a bare message and no idea which route threw or where. On 14 Dec a
 * `async__chunk_47185 is not defined` took four lanes an hour to place, because the log line carried the message and
 * nothing else.
 *
 * The message stays the first field: it is what names the failure. The route names where. Three frames name the file
 * and line without burying the message the way a full stack does in a single log line.
 */
export function routeErrorContext(route: string, err: unknown): {
  route: string;
  error: string;
  stack: string;
} {
  const e = err as { message?: unknown; stack?: unknown } | null | undefined;
  const message =
    e && typeof e.message === "string" && e.message ? e.message : typeof err === "string" ? err : String(err);
  const rawStack = e && typeof e.stack === "string" ? e.stack : "";
  const frames = rawStack
    .split("\n")
    .slice(1) // the first line repeats the message
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(" | ");
  return { route, error: message, stack: frames };
}
