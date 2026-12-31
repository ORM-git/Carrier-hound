/**
 * Offline test for /api/ai/stream and /api/ai: since 31 Dec 2026 both answer one documented "not available"
 * and neither file can reach the provider path (no import of serviceHandler, no environment read).
 * Run: npx tsx scripts/test-streaming-policy.ts
 */
import * as fs from "fs";

let failed = 0;
function check(name: string, cond: boolean) {
  if (!cond) failed++;
  console.log(`${cond ? "PASS" : "FAIL"} ${name}`);
}

for (const file of ["src/app/api/ai/route.ts", "src/app/api/ai/stream/route.ts", "netlify/functions/ai.ts", "src/lib/ai/notAvailable.ts"]) {
  const src = fs.readFileSync(file, "utf8");
  check(`${file} cannot reach the provider path`, !/from "[^"]*(serviceHandler|groq|providers|security)"|process\.env|getRuntimeEnv|fetch\(/.test(src));
}
const spec = fs.readFileSync("docs/openapi.yaml", "utf8");
for (const route of ["/api/ai:", "/api/ai/stream:"]) {
  const block = spec.slice(spec.indexOf(`  ${route}`)).split(/\n {2}\/api/)[0];
  check(`docs/openapi.yaml documents 410 for ${route}`, block.includes('"410"') && block.includes("FEATURE_NOT_AVAILABLE") && !block.includes('"200"'));
}
check("docs/streaming.md says the route is off", fs.readFileSync("docs/streaming.md", "utf8").includes("410"));

console.log(`\n${failed} failed`);
if (failed > 0) process.exit(1);
