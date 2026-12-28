/**
 * src/lib/__tests__/helpers/fakeSupabaseChain.ts
 *
 * One fake of the Supabase query chain, shared by the cleanup cells.
 *
 * Why this exists: the cleanup suites each hand-write their own approximation of the chain, and each one models the
 * chain as it was on the day it was written. When the chain moves, every cell that used a stale copy fails on shape
 * rather than on behaviour - `query.not is not a function`, `query[clause.op] is not a function` - and a red like that
 * says nothing about the product. One copy means one place to keep honest.
 *
 * The rule for every method here: it exists because a production call site uses it, and the comment names that call
 * site by function rather than by line number, because line numbers drift and a stale reference in a harness is the
 * same class of bug as a stale assertion. A method no production line calls does not belong here.
 *
 * The call sites, all in scripts/cleanup.ts:
 *   expiryCandidateQuery        .select(cols), .eq(...) - the base predicate every cleanup read starts from
 *   readExpiryCandidates        .or(expiryCursorFilter(cursor)) to continue from a dated cursor,
 *                               .is('last_seen_at', null).gt('id', cursor.id) to continue through the never-seen head,
 *                               .limit(requested) for one page
 *   countExpiryCandidates       .select(cols, { count: 'exact', head: true }) awaited with no terminal
 *   the purge and hold reads    .range(from, to)
 *   the expiry write            .update(payload).in('id', chunk), awaited - the chain ends there today
 *   the purge delete            .delete().in('id', chunk)
 *
 * And the rule for using it: drive the production function through the fake before trusting it. A fake that agrees
 * with its test and disagrees with production is worse than no fake, because it turns a broken chain into a green
 * cell. `readExpiryCandidates` is the worked example - see scripts/check-fake-chain.ts, which runs the real read
 * against this fake and fails if any method it calls is missing.
 */

export type MethodCall = { method: string; args: unknown[] };

export type TerminalCall = { method: 'limit' | 'range'; arg: unknown; calls: MethodCall[] };

export type Terminal = (call: TerminalCall) => Promise<unknown> | unknown;

/** Methods that only shape the query. Each returns the same chain, as the real builder does. */
const SHAPING_METHODS = [
  'select',
  'eq',
  'neq',
  'or',
  'is',
  'not',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'order',
  'filter',
  'match',
  'like',
  'ilike',
  'contains',
  'containedBy',
  'overlaps',
  'textSearch',
  'single',
  'maybeSingle',
] as const;

export interface ReadChainOptions {
  /** Answers the page the read asked for. `arg` is the limit (a number) or the range ([from, to]). */
  terminal: Terminal;
  /** Called for every shaping method, so a cell can see which filter the read used and count its reads. */
  onMethod?: (call: MethodCall) => void;
  /** Head counts and other callers that await the chain with no terminal. */
  whenAwaited?: (calls: MethodCall[]) => unknown;
}

/**
 * The read chain: `.select(...)` and its shaping methods, ending in `.limit()` or `.range()`.
 *
 * Thenable, so a caller that awaits the chain without a terminal - the head count does exactly that - resolves through
 * `whenAwaited`. With no handler it rejects instead of resolving to `undefined`: a fake that answers "nothing" to a
 * shape it does not model turns an unknown chain into an empty result, which reads as a passing cell.
 */
export function fakeReadChain(options: ReadChainOptions): any {
  const { terminal, onMethod, whenAwaited } = options;
  const calls: MethodCall[] = [];
  const record = (call: MethodCall) => {
    calls.push(call);
    onMethod?.(call);
  };

  const chain: any = {};
  for (const method of SHAPING_METHODS) {
    chain[method] = (...args: unknown[]) => {
      record({ method, args });
      return chain;
    };
  }
  chain.limit = (arg?: unknown) => {
    record({ method: 'limit', args: [arg] });
    return terminal({ method: 'limit', arg, calls: [...calls] });
  };
  chain.range = (from: number, to: number) => {
    record({ method: 'range', args: [from, to] });
    return terminal({ method: 'range', arg: [from, to], calls: [...calls] });
  };
  chain.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
    if (!whenAwaited) {
      return Promise.reject(
        new Error('fakeReadChain: the chain was awaited with no terminal and no whenAwaited handler')
      ).then(resolve, reject);
    }
    return Promise.resolve(whenAwaited([...calls])).then(resolve, reject);
  };
  return chain;
}

export interface WriteChainOptions {
  /** Called when the statement is sent: `ids` are what `.in('id', ...)` was given. */
  send: (statement: { ids: string[]; payload: unknown }) => Promise<unknown> | unknown;
  payload?: unknown;
}

/**
 * The write chain: `.update(payload).in('id', chunk)`, awaited.
 *
 * It stays chainable after `.in()` even though nothing on this branch adds a filter there yet: the guarded write that
 * re-asserts the bucket's rule in the WHERE appends `.lt()`/`.gte()` and then asks for `.select('id')`, and a fake that
 * resolves at `.in()` puts those calls on a Promise. `select('id')` is where the statement is sent in that shape, so
 * it sends there; awaiting the node sends it too, for today's shape.
 */
export function fakeUpdateChain(options: WriteChainOptions): any {
  const { send, payload } = options;
  let ids: string[] = [];
  const node: any = {};
  node.in = (_column: string, values: string[]) => {
    ids = values ?? [];
    return node;
  };
  for (const method of ['lt', 'lte', 'gt', 'gte', 'eq', 'neq', 'is', 'not', 'or']) {
    node[method] = () => node;
  }
  node.select = async () => send({ ids, payload });
  node.then = (resolve: (value: unknown) => unknown) => Promise.resolve(send({ ids, payload })).then(resolve);
  return node;
}
