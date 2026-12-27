/**
 * A row seen again carries a later `expires_at` than the same row seen once (22 Dec 2026).
 *
 * The measured defect: `expires_at` was written from the posting's own date by two adapters and by nobody else, so
 * 4,895 active rows sat past their expiry while still being fetched, and 747,766 had no expiry at all. Nothing could
 * enforce a staleness cutoff without deactivating fresh rows until this write path extended the field on a re-fetch.
 *
 * Run: npx tsx scripts/test-expires-at-extension.ts
 */
import assert from 'assert';
import { extendedExpiresAt, EXPIRES_AT_SEEN_WINDOW_MS } from './utils/expiresAt';
import { buildJobUpdatePayload } from './ingest';

const DAY = 24 * 60 * 60 * 1000;
const seenOnce = '2026-12-20T00:00:00.000Z';
const seenTwice = '2026-12-22T00:00:00.000Z';

// 1. The shape that matters: seen twice ends later than seen once.
const once = extendedExpiresAt(null, seenOnce)!;
const twice = extendedExpiresAt(once, seenTwice)!;
assert.ok(Date.parse(twice) > Date.parse(once), `a second sighting extends the expiry (${once} -> ${twice})`);
assert.strictEqual(twice, new Date(Date.parse(seenTwice) + EXPIRES_AT_SEEN_WINDOW_MS).toISOString(), 'the later sighting sets it');

// 2. A source date already in the past, on a posting that is still listed, does not stay past its expiry.
const sourceDateInThePast = '2026-12-01T00:00:00.000Z';
const refreshed = extendedExpiresAt(sourceDateInThePast, seenTwice)!;
assert.ok(Date.parse(refreshed) > Date.parse(seenTwice), `a stale source date is moved forward, not kept (${refreshed})`);

// 3. A source date further out than the window wins: the rule is "the later of the two", never a shortening.
const farFuture = new Date(Date.parse(seenTwice) + 90 * DAY).toISOString();
assert.strictEqual(extendedExpiresAt(farFuture, seenTwice), farFuture, 'a longer stored expiry is kept as it is');

// 4. A row with no expiry at all gains one on its first re-fetch.
assert.ok(extendedExpiresAt(null, seenOnce), 'an absent expiry is written from the sighting');

// 5. Garbage in, no invention: an unparseable stored value is ignored, an unparseable sighting keeps the stored value.
assert.strictEqual(extendedExpiresAt('not-a-date', seenOnce), new Date(Date.parse(seenOnce) + EXPIRES_AT_SEEN_WINDOW_MS).toISOString(), 'an unparseable stored date is ignored');
assert.strictEqual(extendedExpiresAt(farFuture, 'not-a-date'), farFuture, 'an unparseable sighting leaves the stored value alone');
assert.strictEqual(extendedExpiresAt(null, 'not-a-date'), null, 'nothing to write and nothing to keep');

// 6. The extension is monotonic: no sighting can move an expiry backwards.
for (const day of [0, 1, 7, 30]) {
  const at = new Date(Date.parse(seenOnce) + day * DAY).toISOString();
  const before = extendedExpiresAt(null, seenOnce)!;
  assert.ok(Date.parse(extendedExpiresAt(before, at)!) >= Date.parse(before), `day ${day}: never moves backwards`);
}

// 7. The write itself, not just the helper: the payload an update writes carries the extended expiry. This is the
//    cell that fails on the tree before the change - the builder there passes the source's own date straight through,
//    so a posting still being listed but past its stated date keeps a past expiry.
const pastSource = '2026-12-01T00:00:00.000Z';
const payload = buildJobUpdatePayload({ title: 'Engineer', expires_at: pastSource }, seenTwice);
assert.ok(payload.expires_at, 'the update payload carries an expires_at at all');
assert.ok(
  Date.parse(payload.expires_at) > Date.parse(seenTwice),
  `a re-fetched row's payload expires in the future, not at the source's past date (got ${payload.expires_at})`,
);

// 8. And a row with no expiry gains one from the sighting, through the same builder.
const noExpiry = buildJobUpdatePayload({ title: 'Engineer' }, seenTwice);
assert.ok(noExpiry.expires_at, 'a row with no stored expiry gains one on re-fetch');
assert.strictEqual(noExpiry.expires_at, new Date(Date.parse(seenTwice) + EXPIRES_AT_SEEN_WINDOW_MS).toISOString(), 'set from the sighting');

console.log('expires-at extension test: 8 cells passed');
