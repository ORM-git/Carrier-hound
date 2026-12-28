/**
 * scripts/check-fake-chain.ts
 *
 * Drives the real expiry read through the shared fake, so the fake is proved against production code rather than
 * against a cell's expectation.
 *
 * Why: every red chased in the cleanup suites on 28 Dec was a hand-written fake that agreed with its test and
 * disagreed with production - `query.not is not a function`, `query[clause.op] is not a function`. Those fail on shape,
 * and a shape failure in a fake says nothing about the product. A fake nobody runs production code through is
 * decoration: it can be wrong in exactly the way that matters and stay green.
 *
 * Run: npx tsx scripts/check-fake-chain.ts
 */
import { readExpiryCandidates } from "./cleanup";
import { fakeReadChain } from "../src/lib/__tests__/helpers/fakeSupabaseChain";

const rows = [
  { id: "job-1", last_seen_at: "2026-12-01T00:00:00Z" },
  { id: "job-2", last_seen_at: "2026-12-02T00:00:00Z" },
  { id: "job-3", last_seen_at: "2026-12-03T00:00:00Z" },
];

const reads: string[] = [];
let served = 0;

const chain = fakeReadChain({
  onMethod: ({ method, args }) => reads.push(`${method}(${JSON.stringify(args)})`),
  terminal: ({ method, arg }) => {
    // One page, then a short one: the read must stop on the short page rather than on its bound.
    const size = Number(arg);
    const page = served === 0 ? rows.slice(0, size) : [];
    served += 1;
    reads.push(`-> ${method} page of ${page.length}`);
    return { data: page, error: null };
  },
});

async function main() {
  const drain = await readExpiryCandidates(() => chain, { pageSize: 2, maxRows: 100 });
  console.log("reads:", reads.join(" | "));
  if (drain.rows.length !== 2) {
    throw new Error(`expected the first page's 2 rows through the fake, got ${drain.rows.length}`);
  }
  if (drain.error) throw new Error(`the read reported an error through the fake: ${drain.error.message}`);
  if (!drain.reachedEnd) throw new Error("expected the short page to end the set");
  console.log(
    `OK: the shared fake answered every method readExpiryCandidates calls (${drain.rows.length} row(s), ${drain.pagesRead} page(s))`
  );
}

main().catch((error) => {
  console.error("FAILED:", error.message);
  process.exit(1);
});
