/**
 * The one shape a degraded answer takes.
 *
 * A degraded answer carries its reason and whatever rows it has. It does not get to assert an end: an empty page
 * under degradation means "we could not look", and `hasNextPage: false` is a claim that we did. The status code
 * carries the failure; the body must not add a second, quieter claim on top of it.
 *
 * This lives in one place because it was written out by hand eleven times in the search route and once, differently,
 * in the recommended route - and the recommended route's version was the one that lied, because it answered 200 with
 * `hasNextPage: false` over an empty page while the corpus sat behind it (issue #2148). One function means a future
 * route cannot invent its own degraded body without failing a test that pins this shape.
 */
export interface DegradedBody {
  degraded: true;
  jobs: never[];
  totalCount: null;
  nextCursor: null;
}

export function degradedBody(): DegradedBody {
  return { degraded: true, jobs: [], totalCount: null, nextCursor: null };
}
