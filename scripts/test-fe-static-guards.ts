/**
 * Offline frontend static guards (Frontend rows 20, 22, 31, 40, 46, 63, 100). Tests and docs only: no UI change.
 * Hard rules fail on any violation. Ratchets pin today's count of known gaps, so a NEW gap fails while the
 * existing ones stay listed in docs/frontend-static-guards.md. A ratchet that drops should be lowered in the same PR.
 * Run: npx tsx scripts/test-fe-static-guards.ts
 */
import * as fs from "fs";
import * as path from "path";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`PASS ${name}`); } else { failed++; console.log(`FAIL ${name}${detail ? ` :: ${detail}` : ""}`); }
}
const ROOT = path.resolve(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "__tests__" && e.name !== "node_modules") walk(rel, out); }
    else if (e.name.endsWith(".tsx")) out.push(rel);
  }
  return out;
}
const tsx = walk("src");

// ---- Row 22: PWA manifest guard ------------------------------------------------------------------------------
const manifest = JSON.parse(read("public/manifest.webmanifest"));
check("manifest has name, short_name, start_url, scope, display, colors",
  ["name", "short_name", "start_url", "scope", "display", "background_color", "theme_color"].every((k) => typeof manifest[k] === "string" && manifest[k].length > 0));
check("manifest display is installable (standalone, fullscreen or minimal-ui)", ["standalone", "fullscreen", "minimal-ui"].includes(manifest.display));
check("manifest start_url is inside scope", String(manifest.start_url).startsWith(String(manifest.scope)));

function pngSize(rel: string): [number, number] | null {
  const buf = fs.readFileSync(path.join(ROOT, rel));
  if (buf.length < 24 || buf.toString("hex", 0, 8) !== "89504e470d0a1a0a") return null;
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
const icons: Array<{ src: string; sizes: string }> = Array.isArray(manifest.icons) ? manifest.icons : [];
for (const icon of icons) {
  const rel = path.posix.join("public", icon.src.replace(/^\//, ""));
  const ok = fs.existsSync(path.join(ROOT, rel));
  check(`manifest icon file exists: ${icon.src}`, ok);
  if (ok) {
    const dim = pngSize(rel);
    check(`manifest icon ${icon.src} is a PNG of its declared size ${icon.sizes}`, !!dim && `${dim[0]}x${dim[1]}` === icon.sizes, dim ? `${dim[0]}x${dim[1]}` : "not a png");
  }
}
check("manifest declares a 192x192 and a 512x512 icon", ["192x192", "512x512"].every((s) => icons.some((i) => i.sizes === s)));
const sw = read("public/sw.js");
check("service worker precaches the offline page and that page exists",
  sw.includes("/offline.html") && fs.existsSync(path.join(ROOT, "public/offline.html")));
check("service worker never caches API responses (documents the /api and supabase exclusion)", /api/i.test(sw) && /supabase/i.test(sw));
check("root layout links the manifest", read("src/app/layout.tsx").includes('manifest: "/manifest.webmanifest"'));

// ---- Row 31: keyboard ----------------------------------------------------------------------------------------
const positiveTabIndex = tsx.filter((f) => /tabIndex=\{?["']?[1-9]/.test(read(f)));
check("no positive tabIndex anywhere (it breaks the natural tab order)", positiveTabIndex.length === 0, positiveTabIndex.join(","));

let clickNoKeyboard = 0;
const clickNoKeyboardFiles = new Set<string>();
for (const f of tsx) {
  for (const m of read(f).matchAll(/<(?:div|span)\b[^>]*?onClick=[^>]*?>/gs)) {
    const t = m[0];
    if (t.includes("role=") && !/onKeyDown|onKeyUp|tabIndex/.test(t)) { clickNoKeyboard++; clickNoKeyboardFiles.add(f); }
  }
}
const CLICK_NO_KEYBOARD_BASELINE = 6;
check(`div/span with onClick and a role but no keyboard handler or tabIndex: ${clickNoKeyboard} (ratchet <= ${CLICK_NO_KEYBOARD_BASELINE})`,
  clickNoKeyboard <= CLICK_NO_KEYBOARD_BASELINE, [...clickNoKeyboardFiles].join(","));

// ---- Rows 40 / 63: visible focus -----------------------------------------------------------------------------
check("global :focus-visible rule exists in globals.css", /focus-visible/.test(read("src/app/globals.css")));
let outlineNone = 0;
for (const f of tsx) {
  for (const m of read(f).matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
    const c = m[1] ?? m[2] ?? "";
    if (/(?<![:\w-])outline-none/.test(c) && !/focus(?:-visible)?:(?:ring|outline|border|shadow)/.test(c)) outlineNone++;
  }
}
const OUTLINE_NONE_BASELINE = 1; // FirstJobsWelcome dialog container (programmatic focus target, not a control)
check(`className with outline-none and no focus replacement: ${outlineNone} (ratchet <= ${OUTLINE_NONE_BASELINE})`, outlineNone <= OUTLINE_NONE_BASELINE);

// ---- Row 46: landmarks ---------------------------------------------------------------------------------------
const mainFiles = tsx.filter((f) => /<main[\s>]/.test(read(f)));
// Floor lowered 15 -> 14 on 29 Dec 2026: the worldwide directory was removed (owner: "Ye wala page
// hatao"), and its page and its client both declared a <main>. The check stays - only the count moves.
check("at least 14 files declare a <main> landmark", mainFiles.length >= 14, String(mainFiles.length));
const multiMain = tsx.filter((f) => (read(f).match(/<main[\s>]/g) || []).length > 1);
const MULTI_MAIN_BASELINE = 1; // 1 since 29 Dec 2026: WorldwideClient was removed with the worldwide directory;
                                // LoggedInAppShell.tsx is the one that remains.
check(`files with more than one <main> in the source: ${multiMain.length} (ratchet <= ${MULTI_MAIN_BASELINE})`, multiMain.length <= MULTI_MAIN_BASELINE, multiMain.join(","));
check("root layout does not wrap every page in a second <main>", !/<main[\s>]/.test(read("src/app/layout.tsx")));

// ---- Row 20: startTransition coverage doc stays truthful -----------------------------------------------------
const doc = read("docs/frontend-static-guards.md");
const transitionFiles = tsx.filter((f) => /\b(?:startTransition|useTransition)\b/.test(read(f)));
for (const f of transitionFiles) check(`doc lists transition user: ${f}`, doc.includes(f));
for (const m of doc.matchAll(/^\| `(src\/[^`]+\.tsx)` \| (?:startTransition|useTransition)/gm)) {
  check(`documented transition user still uses it: ${m[1]}`, transitionFiles.includes(m[1]));
}

console.log(`\n[${failed === 0 ? "PASS-LOCAL" : "FAIL"}] ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
