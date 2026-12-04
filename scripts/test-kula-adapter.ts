/**
 * Offline test for the Kula careers list parser. Fixture is synthetic. Run: npx tsx scripts/test-kula-adapter.ts
 */
import assert from "assert";
import { parseKulaCards, KULA_SLUG_RE } from "./adapters/kula";

const card = (id: string, t: string, loc: string, type: string) =>
  `<div class="chakra-card css-1"><span><div><p class="chakra-text css-a">${t}</p></div><div><p class="chakra-text css-b">${loc}</p></div><p class="chakra-text css-c">${type}</p><a href="/acme/${id}-x-y"><span>Apply Now</span></a></span></div>`;
const html = `<html><body>${card("11", "Backend Engineer &amp; Lead", "Pune, India", "Full time<!-- --> • On-Site")}${card("12", "Designer", "Remote", "Part time • Remote")}${card("11", "Backend Engineer &amp; Lead", "Pune, India", "Full time")}<div class="chakra-card css-1"><a href="/other/13-x">Other co</a></div></body></html>`;
const cards = parseKulaCards(html, "acme");
assert.strictEqual(cards.length, 2, "duplicate id and other-company card are dropped");
assert.deepStrictEqual([cards[0].title, cards[0].location, cards[0].typeLine, cards[0].path], ["Backend Engineer & Lead", "Pune, India", "Full time • On-Site", "/acme/11-x-y"]);
assert.strictEqual(cards[1].location, "Remote");
assert.strictEqual(parseKulaCards("<html></html>", "acme").length, 0);
assert(KULA_SLUG_RE.test("infeedo-ai") && !KULA_SLUG_RE.test("a/b") && !KULA_SLUG_RE.test("Acme Co"));
console.log("kula adapter test: all passed");
