/**
 * Whether a URL is a robots.txt fetch.
 *
 * The polite layer fetches robots.txt itself and already decides what a non-OK answer means: a 4xx (403
 * included) is "unavailable", which under RFC 9309 section 2.3.1 means no restriction, so the fetch goes ahead.
 * A caller that treats every 403 as a block therefore disagrees with the code underneath it - and on 20 Dec the
 * description backfill exited 3 having fetched nothing for oracle, the largest backlog in the corpus, because
 * oraclecloud.com answers 403 to robots.txt behind its WAF while serving its job API normally.
 */
export function isRobotsRequest(input: unknown): boolean {
  const url =
    typeof input === 'string'
      ? input
      : (input as { url?: string } | null | undefined)?.url || '';
  return /\/robots\.txt(?:[?#]|$)/i.test(String(url));
}

/** The statuses that stop the whole run, so a block is loud instead of being retried through. */
const BLOCKING_STATUSES = [429, 403, 503];

/**
 * Whether this response stops the run.
 *
 * The single predicate the backfill uses, so the function the test exercises is the function that ships: a
 * blocking status on a posting stops the run, and the same status on robots.txt does not, because the polite
 * layer underneath has already decided that a 4xx robots answer means no restriction (RFC 9309 section 2.3.1).
 *
 * Written as one function and not as a condition at the call site on purpose. The first version of this fix left
 * the decision inline in scripts/backfill-source-descriptions.ts and tested a re-implementation of it, so the
 * file that actually exited 3 on oracle was untested and reverting it kept ten checks green.
 */
export function blocksTheRun(status: number, input: unknown): boolean {
  return BLOCKING_STATUSES.includes(status) && !isRobotsRequest(input);
}
