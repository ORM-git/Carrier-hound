/** Offline test for entity decoding in adapter text fields. Run: npx tsx scripts/test-xml-entities.ts */
import assert from "assert";
import { decodeEntitiesDeep } from "./utils/xml-entities";

assert.strictEqual(decodeEntitiesDeep("Brand &amp; Campaign Designer"), "Brand & Campaign Designer");
assert.strictEqual(decodeEntitiesDeep("Brand &amp;amp; Campaign"), "Brand & Campaign");
assert.strictEqual(decodeEntitiesDeep("Brand &amp;amp;amp; Campaign"), "Brand & Campaign");
assert.strictEqual(decodeEntitiesDeep("R&amp;#38;D"), "R&D");
assert.strictEqual(decodeEntitiesDeep("Caf&#xE9; Manager &#8211; EU"), "Café Manager \u2013 EU");
assert.strictEqual(decodeEntitiesDeep("(m/w/d) &quot;Lead&quot; &#39;x&#39;"), "(m/w/d) \"Lead\" 'x'");
assert.strictEqual(decodeEntitiesDeep("Plain title"), "Plain title");
assert.strictEqual(decodeEntitiesDeep("Fish &chips; &#0; &#99999999;"), "Fish &chips; &#0; &#99999999;");
console.log("xml entities test: all passed");
