#!/usr/bin/env node
// Flip-day probe for /api/jobs/recommended. OWNER-RUN TOOL: agents never run it against production or staging.
// Read-only: issues HTTP GET requests only, sends no body, changes no auth, flag or data. See README.md.
//
//   FLIP_PROBE_TOKEN=<bearer of a signed-in test account> node scripts/flip-probes/probe.mjs <mode> --url <origin> [options]
//   modes:  baseline  flags OFF, before any flip (saves --save file)       rehearsal step 0 / 995.1 / 1000.1
//           tiers     after TIER_CONTINUATION_ENABLED=true (--baseline)      rehearsal step 1 / 995.2-995.5
//           cache     after SHARED_RANKING_CACHE_ENABLED + RANKING_POOL_VERSION, tiers off (--baseline)   steps 3-6 / 1000.1-1000.3
//   options: --query "pageSize=50"  --baseline file.json  --save file.json
// Exit code: 0 PASS, 1 FAIL, 2 usage or request error.
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { judgeBaseline, judgeCache, judgeTiers, render } from "./judge.mjs";

const MODES = ["baseline", "tiers", "cache"];

function parse(argv) {
  const [mode, ...rest] = argv;
  const opts = { mode, query: "pageSize=50" };
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, "")] = rest[i + 1];
  return opts;
}

export async function main(argv, io = {}) {
  const { fetchImpl = globalThis.fetch, env = process.env, read = (p) => readFile(p, "utf8"), write = (p, s) => writeFile(p, s), log = console.log } = io;
  const o = parse(argv);
  if (!MODES.includes(o.mode) || !o.url) { log(`usage: probe.mjs <${MODES.join("|")}> --url <origin> [--query qs] [--baseline file] [--save file]`); return 2; }
  if (!env.FLIP_PROBE_TOKEN) { log("FLIP_PROBE_TOKEN is not set: tiers and cache only act for a signed-in user, so every probe needs one"); return 2; }
  const url = `${o.url.replace(/\/$/, "")}/api/jobs/recommended?${o.query}`;
  const get = async () => {
    const res = await fetchImpl(url, { method: "GET", headers: { Authorization: `Bearer ${env.FLIP_PROBE_TOKEN}`, Accept: "application/json" } });
    if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
    return res.json();
  };
  try {
    const baseline = o.baseline ? JSON.parse(await read(o.baseline)) : null;
    let v;
    if (o.mode === "baseline") {
      const body = await get();
      v = judgeBaseline(body);
      if (o.save) await write(o.save, JSON.stringify(body, null, 1)); // local file only, for the later probes
    } else if (o.mode === "tiers") v = judgeTiers(await get(), baseline);
    else { const first = await get(); v = judgeCache(first, await get(), baseline); }
    log(render(`${o.mode} probe${baseline ? " (with baseline)" : " (no baseline: comparisons skipped)"}`, v));
    return v.pass ? 0 : 1;
  } catch (e) {
    log(`ERROR: ${e?.message ?? e}`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(await main(process.argv.slice(2)));
