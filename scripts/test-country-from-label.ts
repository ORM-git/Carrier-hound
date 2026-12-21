/**
 * Offline test: a remote label that names its country is read, and a town that happens to share a country's name is
 * still a town.
 *
 * 21 Dec 2026, from live rows: 314 rippling boards came back through the v1 list and 33 of their rows stored no
 * country. Seventeen were multi-country labels ("Singapore - Remote; Brunei - Remote") where null is the right
 * answer. Sixteen were a single country the parser could not read - "Belarus - Remote", "Remote - Albania" - and
 * thirteen of those were a country name this module simply did not carry.
 *
 * The obvious fix - adding those names to COUNTRY_MAP - was measured before it shipped and was wrong: it turned
 * "Lebanon, IN" from US to LB and "Karpero, West Macedonia Region, Greece" from GR to null. So the names are
 * resolved only when a remote qualifier makes the country reading the only reading, and this file pins both halves.
 *
 * Run: npx tsx scripts/test-country-from-label.ts
 */
import assert from "assert";
import { detectCountryCode } from "./utils/sanitizer";

// The shape the live rows had: country first, remote second.
assert.strictEqual(detectCountryCode("Belarus - Remote"), "BY");
assert.strictEqual(detectCountryCode("Iran - Remote"), "IR");
assert.strictEqual(detectCountryCode("Iraq - Remote"), "IQ");
assert.strictEqual(detectCountryCode("Libya - Remote"), "LY");
assert.strictEqual(detectCountryCode("Macedonia - Remote"), "MK");
assert.strictEqual(detectCountryCode("Lebanon - Remote"), "LB");
assert.strictEqual(detectCountryCode("Sudan - Remote"), "SD");
assert.strictEqual(detectCountryCode("Tajikistan - Remote"), "TJ");
assert.strictEqual(detectCountryCode("Tunisia - Remote"), "TN");
assert.strictEqual(detectCountryCode("Yemen - Remote"), "YE");
assert.strictEqual(detectCountryCode("Azerbaijan - Remote"), "AZ");
assert.strictEqual(detectCountryCode("Bosnia and Herzegovina - Remote"), "BA");
// ... and the order the parser already read keeps working.
assert.strictEqual(detectCountryCode("Remote - Albania"), "AL");
assert.strictEqual(detectCountryCode("Remote - Germany"), "DE");
assert.strictEqual(detectCountryCode("Germany - Remote"), "DE", "a country the map already carried keeps working in both orders");

// The regression the measurement caught, pinned so it cannot come back: these are places, not countries.
assert.strictEqual(detectCountryCode("Lebanon, IN"), "US", "Lebanon, Indiana is a town in the United States");
assert.strictEqual(detectCountryCode("Karpero, West Macedonia Region, Greece"), "GR", "West Macedonia is a region of Greece");
assert.strictEqual(detectCountryCode("Macedonia, OH"), "US", "Macedonia, Ohio is a town");
assert.strictEqual(detectCountryCode("Albania, MS"), "US", "a bare country name next to a state code stays a town");

// A multi-country remote label has no single answer and must not be given one.
assert.strictEqual(detectCountryCode("Singapore - Remote; Brunei - Remote; Malaysia - Remote"), null);
assert.strictEqual(detectCountryCode("Canada - Remote; EU - Remote; USA - Remote"), null);
// A region is not a country.
assert.strictEqual(detectCountryCode("Latin America - Remote"), null);

// The misspelling, measured on the same run.
assert.strictEqual(detectCountryCode("Wordwide"), "XX", "a misspelling of worldwide is not ambiguity");
assert.strictEqual(detectCountryCode("Worldwide"), "XX");
assert.strictEqual(detectCountryCode("Remote"), "XX");

console.log("country-from-label test: 24 passed");
