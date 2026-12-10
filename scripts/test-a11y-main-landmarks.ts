import fs from "fs";
import path from "path";

const TARGET_FILES = [
  "src/app/login/page.tsx",
  "src/app/signup/page.tsx",
  "src/app/radar/page.tsx",
  "src/app/privacy-policy/page.tsx",
  "src/app/terms-and-conditions/page.tsx",
];

const SHELL_FILE = "src/components/shell/LoggedInAppShell.tsx";

/**
 * The landmark a page inherits when it renders inside the shared app shell. Keyed on the markup itself, so a page
 * only inherits it while the shell actually renders one: an empty or refactored shell fails the page, not a comment
 * or a file list that can drift away from what the shell renders.
 */
const SHELL_MAIN = /<main\b[^>]*\bid="main-content"/;

/** A page that renders its content inside the shared shell. */
const SHELL_IMPORT = /from\s+["']@\/components\/shell\/LoggedInAppShell["']/;
const SHELL_USAGE = /<LoggedInAppShell[\s>]/;

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

export type LandmarkResult = {
  file: string;
  hasOwnMain: boolean;
  rendersInsideShell: boolean;
  shellProvidesMain: boolean;
  passed: boolean;
};

export function verifyMainLandmarks(
  fileContents: Record<string, string>,
  shellContent = ""
): { passed: boolean; results: LandmarkResult[] } {
  const results: LandmarkResult[] = [];
  let passed = true;

  // Comments are stripped before every test: a page that mentions <main> in prose, or a shell whose landmark is
  // commented out, must not satisfy the check.
  const shellProvidesMain = SHELL_MAIN.test(stripComments(shellContent));

  for (const file of TARGET_FILES) {
    const content = stripComments(fileContents[file] || "");
    const hasOwnMain = /<main(\s+[^>]*|>)/.test(content) && /<\/main>/.test(content);
    const rendersInsideShell = SHELL_IMPORT.test(content) && SHELL_USAGE.test(content);
    // A page with its own landmark passes on that. A page without one passes only if it renders inside the shell
    // AND the shell really renders the landmark. Neither: fail.
    const filePassed = hasOwnMain || (rendersInsideShell && shellProvidesMain);

    if (!filePassed) passed = false;

    results.push({ file, hasOwnMain, rendersInsideShell, shellProvidesMain, passed: filePassed });
  }

  return { passed, results };
}

function read(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function main() {
  const mode = process.argv.find((a) => a.startsWith("--negative-control")) || "";
  const isNegativeControl = mode === "--negative-control";
  const isShellNegative = mode === "--negative-control-shell";
  const isNoLandmarkNegative = mode === "--negative-control-none";

  console.log("==================================================================================");
  console.log("            TEST: MAIN LANDMARK PRESENCE ON AUTH, RADAR & LEGAL PAGES             ");
  if (isNegativeControl) console.log("            MODE: NEGATIVE CONTROL (login page loses its own <main>)               ");
  if (isShellNegative) console.log("            MODE: NEGATIVE CONTROL (the shell stops rendering <main>)               ");
  if (isNoLandmarkNegative) console.log("            MODE: NEGATIVE CONTROL (a page with neither its own nor the shell's)    ");
  console.log("==================================================================================\n");

  const fileContents: Record<string, string> = {};
  for (const relPath of TARGET_FILES) fileContents[relPath] = read(relPath);
  let shellContent = read(SHELL_FILE);

  if (isNegativeControl) {
    // A page that owns its landmark loses it: it must fail.
    fileContents["src/app/login/page.tsx"] = fileContents["src/app/login/page.tsx"]
      .replace(/<main/g, "<div")
      .replace(/<\/main>/g, "</div>");
  }

  if (isShellNegative) {
    // The shell keeps its shape but stops rendering the landmark: the page that inherits it must fail.
    shellContent = shellContent.replace(/<main\b/g, "<div").replace(/<\/main>/g, "</div>");
  }

  if (isNoLandmarkNegative) {
    // A page with no landmark of its own that does not render inside the shell either.
    fileContents["src/app/radar/page.tsx"] = [
      '"use client";',
      "export default function Page() {",
      "  return <div className=\"p-4\">no landmark here</div>;",
      "}",
    ].join("\n");
  }

  const { passed, results } = verifyMainLandmarks(fileContents, shellContent);

  for (const r of results) {
    const how = r.hasOwnMain
      ? "own <main>"
      : r.rendersInsideShell && r.shellProvidesMain
      ? "inherits <main id=\"main-content\"> from LoggedInAppShell"
      : r.rendersInsideShell
      ? "renders inside the shell, but the shell renders no <main>"
      : "no landmark of its own and not inside the shell";
    console.log(`[${r.passed ? "PASS" : "FAIL"}] ${r.file.padEnd(42)} -> ${how}`);
  }

  if (mode) {
    if (!passed) {
      console.log(`\n[NEGATIVE CONTROL] PASS-LOCAL: ${mode} correctly caused test failure.`);
      process.exit(1);
    }
    console.error(`\n[NEGATIVE CONTROL] FAIL: ${mode} did not trigger failure!`);
    process.exit(0);
  }

  if (!passed) {
    console.error("\nVERDICT: FAIL - One or more pages have no <main> landmark, own or inherited.");
    process.exit(1);
  }

  console.log("\nVERDICT: PASS-LOCAL (every page has a <main> landmark, its own or inherited from the shell)");
  process.exit(0);
}

if (require.main === module) {
  main();
}
