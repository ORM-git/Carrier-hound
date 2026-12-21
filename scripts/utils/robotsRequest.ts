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
