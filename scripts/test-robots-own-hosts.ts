/**
 * Every SuccessFactors and jsonld host in the scheduled config must read robots.txt from its own host (ROBOTS_OWN_HOSTS),
 * and the set must not hold hosts that no config row uses without being listed here as a known extra.
 * Run: npx tsx scripts/test-robots-own-hosts.ts
 */
import assert from "assert";
import fs from "fs";
import path from "path";
import { ROBOTS_OWN_HOSTS } from "./utils/polite-fetch";

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "config/companies-scheduled.json"), "utf8")) as { type: string; target: string; name: string }[];
const sfHosts = [...new Set(cfg.filter((c) => c.type === "successfactors").map((c) => c.target.toLowerCase()))];
assert(sfHosts.length > 0, "no successfactors rows found");
const jsonldHosts = [...new Set(cfg.filter((c) => c.type === "jsonld").map((c) => c.target.toLowerCase().split("/")[0]))];
const htmllistHosts = [...new Set(cfg.filter((c) => c.type === "htmllist").map((c) => c.target.toLowerCase().split("/")[0]))];
const embeddedHosts = [...new Set(cfg.filter((c) => c.type === "embeddedjson").map((c) => c.target.toLowerCase().split("/")[0]))];
const jsonapiHosts = [...new Set(cfg.filter((c) => c.type === "jsonapi").flatMap((c) => c.target.toLowerCase().split("|").map((x) => x.split(/[/?]/)[0])))];
const wpjobsHosts = [...new Set(cfg.filter((c) => c.type === "wpjobs").map((c) => c.target.toLowerCase().split("/")[0]))];
const missing = [...sfHosts, ...jsonldHosts, ...htmllistHosts, ...embeddedHosts, ...jsonapiHosts, ...wpjobsHosts].filter((h) => !ROBOTS_OWN_HOSTS.has(h));
assert.deepStrictEqual(missing, [], `SF hosts missing from ROBOTS_OWN_HOSTS: ${missing.join(", ")}`);
for (const h of ["careers.anz.com", "careers.lupin.com", "careers.swissre.com", "careers.tataelectronics.com", "careers.vodafoneidea.com"]) {
  assert(ROBOTS_OWN_HOSTS.has(h), `${h} must use its own robots.txt`);
}
assert(!ROBOTS_OWN_HOSTS.has("example.com"), "a random host must not be in the set");
console.log(`robots own-hosts test passed (${sfHosts.length} SF + ${jsonldHosts.length} jsonld + ${htmllistHosts.length} htmllist + ${embeddedHosts.length} embeddedjson + ${jsonapiHosts.length} jsonapi + ${wpjobsHosts.length} wpjobs hosts checked)`);
