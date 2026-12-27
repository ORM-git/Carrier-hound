#!/usr/bin/env node
/**
 * The admin address must never ship in the client bundle.
 *
 * On 2026-12-11 the internal admin address was inside the /admin client chunk: a "use client" layout
 * imported it from a shared constants module, and admin/users carried a second copy as a hardcoded
 * comparison. A source-level test only sees what the import graph says. This reads the build output,
 * which is what a browser actually downloads, and fails on any form of the address it can decode.
 *
 * Sources of truth:
 *  - addresses: src/lib/admin/allowList.server.ts (server-only, the only copy), falling back to
 *    src/lib/admin/constants.ts on an older tree so the check still means something before the split.
 *  - scanned output: .next/static (what the app serves) and out/ (the static export Netlify publishes).
 *
 * What counts as a hit, per file:
 *  - the address as a literal, in any case;
 *  - the same text after decoding \uXXXX / \xXX escapes, %XX URL encoding and &#NN;/&#xNN; HTML
 *    entities, which is how a JSON blob, an inlined RSC payload or a sourcemap could carry it;
 *  - the same text with quotes, backticks, plus signs and whitespace removed, which catches a value
 *    split into adjacent string literals;
 *  - the base64 and base64url encodings of the address.
 *
 * Known limits, stated rather than hidden: this cannot see a value that is hashed, encrypted, split
 * across two separate files, or fetched from a server. Those are not this check's problem; the fix is
 * that the client never holds the allow-list at all, and
 * src/lib/__tests__/security/adminAllowListClientBoundary.test.ts enforces the import boundary.
 *
 * Usage:
 *   node scripts/check-admin-identity-in-bundle.mjs             # check the build output
 *   node scripts/check-admin-identity-in-bundle.mjs --self-test # prove the detector still detects
 *
 * Exit 0 clean; exit 1 on a leak, or when there is no build output to check.
 */
import { readFileSync, readdirSync, existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.cwd();

// Where the allow-list may live: the server-only module that holds it today, and the shared constants
// module it was moved out of. Reading both keeps this check honest on an older tree (it still finds the
// address and fails) and on the fixed tree (constants.ts holds none).
const ALLOW_LIST_SOURCES = ["src/lib/admin/allowList.server.ts", "src/lib/admin/constants.ts"];
const SCAN_TARGETS = [".next/static", "out"];

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

function mask(address) {
  const [local, domain] = address.split("@");
  return `${local.slice(0, 3)}${"*".repeat(Math.max(local.length - 3, 3))}@${domain}`;
}

/** Every address literal the admin allow-list declares, from whichever module holds it. */
function allowListAddresses() {
  const found = new Set();
  const sources = [];
  for (const relative of ALLOW_LIST_SOURCES) {
    const file = path.join(root, relative);
    if (!existsSync(file)) continue;
    sources.push(relative);
    for (const match of readFileSync(file, "utf8").matchAll(/["'`]([^"'`\s@]+@[^"'`\s]+)["'`]/g)) {
      const address = match[1].trim().toLowerCase();
      if (address.includes("@")) found.add(address);
    }
  }
  if (sources.length === 0) {
    fail(`neither ${ALLOW_LIST_SOURCES.join(" nor ")} exists. This check reads the allow-list from source, so it has nothing to look for.`);
  }
  if (found.size === 0) {
    fail(`no address literal found in ${sources.join(", ")}. Either the allow-list moved or this check is looking at the wrong modules.`);
  }
  return [...found];
}

/**
 * The needle forms for one address. `plain` forms are matched against the decoded, lowercased haystack;
 * `binary` forms (base64, which is case-sensitive) against the raw bytes.
 */
function needleForms(address) {
  const plain = new Set([address, address.replace(/@/g, "%40")]);
  plain.add(address.replace(/@/g, "&#64;"));
  plain.add(address.replace(/@/g, "&commat;"));
  // Adjacent string literals: "local" + "@" + "domain" leaves the address once quoting is stripped.
  const stripped = address.replace(/[\s"'`+]/g, "");
  const binary = new Set([
    Buffer.from(address, "utf8").toString("base64"),
    Buffer.from(address, "utf8").toString("base64url"),
    Buffer.from(address, "utf8").toString("base64").replace(/=+$/, ""),
  ]);
  return { plain: [...plain], stripped, binary: [...binary] };
}

function decodeEscapes(text) {
  return text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d{2,5});/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]{2,4});/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function* walkFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walkFiles(full);
    else if (entry.isFile()) yield full;
  }
}

/** Files under `dir` that carry the address in any form this check can decode. */
function scan(dir, forms) {
  const hits = [];
  let files = 0;
  for (const file of walkFiles(dir)) {
    files += 1;
    // latin1 keeps binary assets (fonts, images) readable without a decode throw.
    const raw = readFileSync(file, "latin1");
    const rawLower = raw.toLowerCase();
    const decodedLower = decodeEscapes(raw).toLowerCase();
    const decodedStripped = decodedLower.replace(/[\s"'`+]/g, "");
    const matched = [];
    for (const form of forms) {
      const byEncoding = form.binary.some((needle) => raw.includes(needle));
      const byPlain = form.plain.some((needle) => rawLower.includes(needle) || decodedLower.includes(needle));
      const byStripping = decodedStripped.includes(form.stripped);
      if (byEncoding || byPlain || byStripping) {
        matched.push({
          address: form.address,
          how: [byEncoding && "base64", byPlain && "literal-or-escaped", byStripping && "split-literal"]
            .filter(Boolean)
            .join(", "),
        });
      }
    }
    if (matched.length > 0) hits.push({ file: path.relative(root, file), matched });
  }
  return { files, hits };
}

function selfTest(forms) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "admin-bundle-self-test-"));
  try {
    const address = forms[0].address;
    const cases = {
      "plain chunk": `const admin="${address}";`,
      "escaped rsc payload": `{"email":"${address.replace(/[a-z]/i, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}"}`,
      "percent-encoded json": `{"email":"${address.replace(/@/g, "%40")}"}`,
      "split literal": `const a="${address.split("@")[0]}"+"@"+"${address.split("@")[1]}";`,
      "base64 blob": `{"x":"${Buffer.from(address, "utf8").toString("base64")}"}`,
    };
    let detected = 0;
    for (const [label, body] of Object.entries(cases)) {
      const file = path.join(dir, `${label.replace(/\s+/g, "-")}.js`);
      writeFileSync(file, body);
      const { hits } = scan(dir, forms);
      if (hits.length !== 1) {
        fail(`self-test: the scanner missed the address in the "${label}" case. The detector is broken, so a green run would mean nothing.`);
      }
      detected += 1;
      rmSync(file);
    }
    // And a negative control: ordinary output must not trip it.
    writeFileSync(path.join(dir, "clean.js"), `const admin="ops@example.com";const n=1;`);
    const { hits } = scan(dir, forms);
    if (hits.length !== 0) {
      fail(`self-test: the scanner flagged a clean file (${hits.map((h) => h.file).join(", ")}). The detector has false positives, so a red run would mean nothing.`);
    }
    console.log(`self-test: detector catches ${detected} forms (plain, escaped RSC, percent-encoded, split literal, base64) and clears a clean file.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const addresses = allowListAddresses();
const forms = addresses.map((address) => ({ address, ...needleForms(address) }));
console.log(`admin identity check: ${addresses.length} allow-listed address(es) ${addresses.map(mask).join(", ")}`);

if (process.argv.includes("--self-test")) selfTest(forms);

const targets = SCAN_TARGETS.filter((t) => existsSync(path.join(root, t)));
if (targets.length === 0) {
  fail(`no build output found (looked for ${SCAN_TARGETS.join(", ")}). Run \`npm run build\` first: this check reads the bundle a browser downloads, so it cannot pass without one.`);
}

let totalFiles = 0;
const allHits = [];
for (const target of targets) {
  const { files, hits } = scan(path.join(root, target), forms);
  totalFiles += files;
  allHits.push(...hits);
  console.log(`  ${target}: ${files} files scanned, ${hits.length} carrying an admin address`);
}

if (allHits.length > 0) {
  console.error(`\nFAIL: an admin allow-list address is in the client bundle (${allHits.length} file(s)):`);
  for (const hit of allHits) {
    for (const match of hit.matched) console.error(`  ${hit.file}  ${mask(match.address)}  [${match.how}]`);
  }
  console.error(`\nThe admin allow-list is server-only (src/lib/admin/allowList.server.ts). Anything that needs`);
  console.error(`the verdict asks the server (GET /api/admin/me) instead of importing or hardcoding the list.`);
  process.exit(1);
}

console.log(`\nPASS: no admin allow-list address in ${totalFiles} client output files (${targets.join(", ")}).`);
