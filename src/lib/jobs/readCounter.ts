/**
 * A count of the database queries a request made, published beside its durations.
 *
 * WHY. On 21 Dec the search route's cost could not be attributed: `db 205ms` against `app 1.52s` on a single-id
 * primary-key lookup said the time was not in the query, and the next question - how many round trips the request
 * makes - had no answer anywhere. It cannot be read off the source either: the route's reads are conditional
 * (hydration only when rows came back, a continuation probe only past a window), so the number depends on the request.
 *
 * A COUNT, not a duration, is the useful part: a duration measured from one vantage is mostly distance to the
 * database, and the product's readers are on another continent from where these numbers get taken. A count is the
 * same for every reader, so it stays true when the timings do not.
 *
 * What counts as one: one `from()` call, which is one PostgREST query builder. A builder that is created and never
 * awaited would be counted and not paid for, so this is "queries issued", not "queries executed" - the route builds
 * and awaits in one expression, and the cell in the route's own test pins the number against the fake's own read log.
 */

/** Mutable per-request counter. Pass the same object to the client and to the response. */
export type ReadCounter = { reads: number };

export function createReadCounter(): ReadCounter {
  return { reads: 0 };
}

type Fromable = { from: (table: string) => unknown };

/**
 * Wrap a Supabase client so every `from()` increments `counter`, and everything else passes through untouched.
 *
 * The wrapper is a Proxy rather than a copy so the client's own identity and its non-`from` members - `auth`, `rpc`,
 * anything added later - keep working without this module knowing about them. Methods are bound to the target: a
 * Supabase client's methods are not guaranteed to be callable with a different `this`, and a silent break here would
 * turn a measurement into an outage.
 */
export function countingClient<T extends Fromable>(client: T, counter: ReadCounter): T {
  return new Proxy(client, {
    get(target, property) {
      if (property === "from") {
        return (table: string) => {
          counter.reads += 1;
          return target.from(table);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as T;
}

/**
 * The description for a read count comes from `dbReadCountDesc` in `serverTiming.ts`, not from here.
 *
 * One rule, one function: a mark carries `reads N` only when something was counted, because "zero reads" is a claim a
 * path that never reached the database cannot support (main, 21 Dec). Two counters with two versions of that rule is
 * how the marks drift apart, so this module counts and the shared helper words it.
 */
