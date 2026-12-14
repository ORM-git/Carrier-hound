/**
 * The ladder's tail read, behind one function.
 *
 * Owner, 14 Dec: the tail fills a page past the composed pools, and its failure is a state the feed has to survive -
 * the page keeps the boundary it started from instead of ending the chain where a slow read stopped. That branch
 * needs a test that can make exactly this read not answer, at the read boundary rather than by counting queries, so
 * the call sits in its own module and a test can replace it.
 */
export async function readLadderTail<T>(run: () => Promise<T>): Promise<T> {
  return await run();
}
