/**
 * Every page that people land on needs exactly one main landmark. Some pages render it themselves; others are wrapped
 * by a shell that owns it (LoggedInAppShell renders <main id="main-content">). A per-file literal <main> requirement
 * called the wrapped pages broken, so this resolves the components a page renders and accepts a landmark that comes
 * from one of them, as long as that component is actually used in the page's markup.
 */
import fs from "fs";
import path from "path";

const TARGET_FILES = [
  "src/app/login/page.tsx",
  "src/app/signup/page.tsx",
  "src/app/radar/page.tsx",
  "src/app/privacy-policy/page.tsx",
  "src/app/terms-and-conditions/page.tsx",
];

const hasMainTag = (content: string) => /<main(\s+[^>]*|>)/.test(content) && /<\/main>/.test(content);

export interface LandmarkResult {
  file: string;
  hasMainOpening: boolean;
  hasMainClosing: boolean;
  /** Component the page renders that owns the landmark, when the page does not own one itself. */
  landmarkOwner?: string;
}

/** Imported bindings of a page, with the module specifier they came from. */
function importedBindings(content: string): Array<{ name: string; specifier: string }> {
  const out: Array<{ name: string; specifier: string }> = [];
  const importRe = /import\s+(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["']([^"']+)["']/g;
  for (const m of content.matchAll(importRe)) {
    const [, defaultName, named, specifier] = m;
    if (defaultName) out.push({ name: defaultName, specifier });
    if (named) {
      for (const part of named.split(",")) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name) out.push({ name, specifier });
      }
    }
  }
  return out;
}

function resolveSpecifier(specifier: string, root: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = path.join(root, "src", specifier.slice(2));
  else if (specifier.startsWith(".")) base = path.resolve(root, "src/app", specifier);
  else return null;
  for (const candidate of [base, `${base}.tsx`, `${base}.ts`, path.join(base, "index.tsx")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export function verifyMainLandmarks(
  fileContents: Record<string, string>,
  options: { root?: string; readFile?: (absPath: string) => string | null } = {}
): { passed: boolean; results: LandmarkResult[] } {
  const root = options.root ?? process.cwd();
  const readFile = options.readFile ?? ((p: string) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null));
  const results: LandmarkResult[] = [];
  let passed = true;

  for (const file of TARGET_FILES) {
    const content = fileContents[file] || "";
    const own = hasMainTag(content);
    const result: LandmarkResult = {
      file,
      hasMainOpening: /<main(\s+[^>]*|>)/.test(content),
      hasMainClosing: /<\/main>/.test(content),
    };

    if (!own) {
      // The page may hand its landmark to a component it renders. Only a component that is actually used in the
      // page's JSX counts, and only if that component renders <main> itself.
      for (const { name, specifier } of importedBindings(content)) {
        if (!new RegExp(`<${name}[\\s/>]`).test(content)) continue;
        const abs = resolveSpecifier(specifier, root);
        if (!abs) continue;
        const componentSource = readFile(abs);
        if (componentSource && hasMainTag(componentSource)) {
          result.landmarkOwner = path.relative(root, abs);
          break;
        }
      }
    }

    if (!own && !result.landmarkOwner) passed = false;
    results.push(result);
  }

  return { passed, results };
}

function main() {
  const isNegativeControl = process.argv.includes("--negative-control");
  console.log("==================================================================================");
  console.log("            TEST: MAIN LANDMARK PRESENCE ON AUTH, RADAR & LEGAL PAGES             ");
  if (isNegativeControl) {
    console.log("            MODE: NEGATIVE CONTROL (Simulating missing <main> tag in memory)      ");
  }
  console.log("==================================================================================\n");

  const fileContents: Record<string, string> = {};
  for (const relPath of TARGET_FILES) {
    fileContents[relPath] = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
  }

  if (isNegativeControl) {
    // Invert in memory: strip <main> tags from login page (it owns its landmark, and renders no shell that has one).
    fileContents["src/app/login/page.tsx"] = fileContents["src/app/login/page.tsx"]
      .replace(/<main/g, "<div")
      .replace(/<\/main>/g, "</div>");
  }

  const { passed, results } = verifyMainLandmarks(fileContents);

  for (const r of results) {
    const ok = (r.hasMainOpening && r.hasMainClosing) || Boolean(r.landmarkOwner);
    const where = r.hasMainOpening && r.hasMainClosing
      ? "own <main>"
      : r.landmarkOwner
      ? `landmark from ${r.landmarkOwner}`
      : "NO landmark";
    console.log(`[${ok ? "PASS" : "FAIL"}] ${r.file.padEnd(42)} -> ${where}`);
  }

  if (isNegativeControl) {
    if (!passed) {
      console.log("\n[NEGATIVE CONTROL] PASS-LOCAL: Missing <main> tag correctly caused test failure.");
      process.exit(1);
    } else {
      console.error("\n[NEGATIVE CONTROL] FAIL: Negative control did not trigger failure!");
      process.exit(0);
    }
  }

  if (!passed) {
    console.error("\nVERDICT: FAIL - One or more pages have no main landmark, neither their own nor from a rendered shell.");
    process.exit(1);
  }

  console.log("\nVERDICT: PASS-LOCAL (All 5 pages have a main landmark, their own or from the shell they render)");
  process.exit(0);
}

if (require.main === module) {
  main();
}
