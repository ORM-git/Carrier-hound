/**
 * The ladder's switch, kept apart from the ladder's vocabulary.
 *
 * src/lib/jobs/relaxationLadder.ts is imported by the card, so it stays free of the flag registry and the server
 * env. This module is the server-side read, and it applies the registered rule ("off_by_explicit_false") rather than
 * its own copy of it.
 *
 * Owner, 11 Dec and 13 Dec: the ladder ships with the deploy instead of depending on an env var nobody can read from
 * the worker. An unset, empty or unrecognised value means ON; only an explicit false turns it off.
 */
import { isFlagEnabled } from "@/lib/flags/flags";

export function ladderEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return isFlagEnabled("TIER_CONTINUATION_ENABLED", env);
}
