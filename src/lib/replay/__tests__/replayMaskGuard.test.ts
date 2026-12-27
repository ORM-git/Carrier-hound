/**
 * The replay-masking guard: every file a non-shell page can render must mask the personal text it prints.
 *
 * Why (17 Dec, keeper's finding on #2672): LoggedInAppShell masks its whole <main> by default, so any page that mounts
 * it is covered. /jobs never mounts the shell - it renders AppTopBar directly - so the busiest signed-in page in the
 * product was protected only by six hand-kept markers, and replays are kept 30 days and cannot be recalled. Every other
 * personal surface is covered by a mechanism; this one was covered by discipline.
 *
 * What this asserts, in one sentence: for every page that neither mounts the shell nor sits under a layout that masks
 * its children, no file reachable from it renders a personal field by name outside a `data-ph-mask` element.
 *
 * Three limits, stated rather than implied:
 * - Detection is vocabulary-based (BARE_PERSONAL_FIELD for a name that is personal on its own, QUALIFIED_PERSONAL_FIELD
 *   for one that is personal only behind candidate/profile/applicant/resume). A personal value rendered through a
 *   neutral prop name is invisible at the child that prints it; the parent that names the field is caught instead,
 *   because the scan runs over every file in the tree rather than a list of known components.
 * - A value that is personal only by provenance - a string built elsewhere and passed down - cannot be seen without
 *   types, and is not covered here.
 * - The walk follows imports from the unmasked pages rather than reading every .tsx in the repo. Reading all of them
 *   would flag the text under the shell's masked <main>, which is masked by mechanism and needs no marker, and the
 *   escapes that would silence those hits are exactly the ignore list this guard exists to avoid.
 *
 * The escape hatch is a line-level `replay-safe: <reason>` comment, and a reason of at least eight characters is
 * required. That is deliberate: the failure mode of every guard of this shape is that the first legitimate block
 * becomes an ignore list at the top of a file, so an exception has to be written in the diff, next to the line it
 * exempts, with a reason someone can review.
 */
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { scanFileForUnmaskedPersonalText, scanPortalChildren } from "../replayMaskScan";

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (["__tests__", "node_modules", ".next"].includes(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if ([".tsx", ".ts"].includes(extname(path))) out.push(path);
  }
  return out;
}

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = resolve(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null;
  for (const ext of [".tsx", ".ts", "/index.tsx", "/index.ts"]) {
    if (existsSync(base + ext)) return base + ext;
  }
  return null;
}

/** Every file a page can render, by following its import statements. */
function reachableFrom(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    const re = /from\s+["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(source)) !== null) {
      const target = resolveImport(file, match[1]);
      if (target) stack.push(target);
    }
  }
  return seen;
}

/** A page whose whole tree is already masked by an ancestor layout (the admin layout does this with data-ph-block). */
function coveredByLayout(page: string): boolean {
  const parts = dirname(page).split("/");
  for (let i = parts.length; i >= 2; i--) {
    const layout = `${parts.slice(0, i).join("/")}/layout.tsx`;
    if (!existsSync(layout)) continue;
    const source = readFileSync(layout, "utf8");
    const masks = source.includes("data-ph-block") || source.includes("data-ph-mask");
    if (masks && source.includes("{children}")) return true;
  }
  return false;
}

function unmaskedPages(): string[] {
  return walk(join(ROOT, "src/app"))
    .filter((f) => /src\/app\/.*page\.tsx$/.test(f))
    .filter((f) => !readFileSync(f, "utf8").includes("LoggedInAppShell"))
    .filter((f) => !coveredByLayout(f));
}

/** The file a component used in this one comes from, through that file's own import declarations. */
function resolveLocalComponent(from: string, component: string): string | null {
  const source = readFileSync(from, "utf8");
  const patterns = [
    new RegExp(`import\\s*\\{[^}]*\\b${component}\\b[^}]*\\}\\s*from\\s*["']([^"']+)["']`),
    new RegExp(`import\\s+${component}\\s+from\\s*["']([^"']+)["']`),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(source);
    if (match) return resolveImport(from, match[1]);
  }
  return null;
}

/**
 * What the portals render, and their own trees.
 *
 * A portal renders into document.body, so an ancestor's mask does not cover it - the mask does not follow the React tree
 * through a portal. The shell's masked <main> is therefore no protection for anything portalled out of it, and /radar
 * mounts the shell, so neither CmGlobe nor AccountMenu is in the reachable set above. This is the second root set.
 */
function portalRoots(): {
  files: Set<string>;
  violations: ReturnType<typeof scanPortalChildren>["violations"];
  opaque: ReturnType<typeof scanPortalChildren>["opaque"];
} {
  const files = new Set<string>();
  const violations: ReturnType<typeof scanPortalChildren>["violations"] = [];
  const opaque: ReturnType<typeof scanPortalChildren>["opaque"] = [];
  for (const file of walk(join(ROOT, "src"))) {
    if (!file.endsWith(".tsx")) continue;
    const source = readFileSync(file, "utf8");
    if (!source.includes("createPortal")) continue;
    const portal = scanPortalChildren(file, source);
    violations.push(...portal.violations);
    opaque.push(...portal.opaque);
    for (const component of portal.components) {
      const target = resolveLocalComponent(file, component);
      if (!target) continue;
      for (const reachable of reachableFrom(target)) files.add(reachable);
    }
  }
  return { files, violations, opaque };
}

describe("a component that prints a personal value outside every mask", () => {
  const personal = (body: string) => `export function Panel() {\n  return (\n${body}\n  );\n}\n`;

  it("is reported when nothing masks it", () => {
    // The proof case: this is the component the guard exists to catch, and it is the shape the next /jobs panel takes.
    const hits = scanFileForUnmaskedPersonalText("Panel.tsx", personal(`    <div>{profile.email}</div>`));
    expect(hits).toHaveLength(1);
    expect(hits[0].reason).toBe("unmasked");
  });

  it("is not reported when the element that prints it carries data-ph-mask", () => {
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", personal(`    <div data-ph-mask="">{profile.email}</div>`))).toEqual([]);
    // Masking an ancestor masks everything under it, which is how the shell covers a whole page.
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", personal(`    <section data-ph-mask=""><div><span>{user.fullName}</span></div></section>`))).toEqual([]);
  });

  it("is not reported when the line above says why it is safe", () => {
    const source = personal(
      `    <div>\n      {/* replay-safe: this address is a support mailbox, not a person */}\n      <span>{profile.email}</span>\n    </div>`,
    );
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", source)).toEqual([]);
  });

  it("is still reported when the escape carries no reason", () => {
    // Without this case the hatch becomes the ignore list: a bare `replay-safe:` must not silence anything.
    const source = personal(`    <div>\n      {/* replay-safe: */}\n      <span>{profile.email}</span>\n    </div>`);
    const hits = scanFileForUnmaskedPersonalText("Panel.tsx", source);
    expect(hits).toHaveLength(1);
    expect(hits[0].reason).toBe("escape-without-reason");
  });

  it("judges the value, not the container around it", () => {
    // A ternary that wraps elements is not itself a render of personal text: flagging containers reports every
    // conditional in the codebase and buries the real hits. The leaf inside is what matters.
    const containerOnly = personal(`    <div>{loading ? <span>Loading</span> : null}</div>`);
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", containerOnly)).toEqual([]);
    const leafInside = personal(`    <div>{loading ? <span>{profile.email}</span> : null}</div>`);
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", leafInside)).toHaveLength(1);
  });

  it("judges the shapes that put a derived name on screen", () => {
    // A derived initial, a concatenated name and a conditional are all a reader's name on the page, and the plain-leaf
    // rule alone missed every one of them.
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", personal(`    <div>{email.charAt(0).toUpperCase()}</div>`))).toHaveLength(1);
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", personal(`    <div>{firstName + " " + lastName}</div>`))).toHaveLength(1);
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", personal(`    <div>{isPro ? profile.email : ""}</div>`))).toHaveLength(1);
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", personal(`    <div>{userInitial}</div>`))).toHaveLength(1);
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", personal(`    <div>{candidate.name}</div>`))).toHaveLength(1);
  });

  it("does not treat an employer's headline as a person", () => {
    // `headline` is a personal field only as `candidate.headline`. As a bare word it is a company or job headline, and a
    // vocabulary entry that fires on those manufactures escapes until someone switches the guard off.
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", personal(`    <div>{item.headline}</div>`))).toEqual([]);
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", personal(`    <div>{candidate.headline}</div>`))).toHaveLength(1);
  });

  it("judges a portal as its own root, because the mask does not follow the React tree through one", () => {
    const portalled = (child: string) => `import { createPortal } from "react-dom";\nexport function P() {\n  return createPortal(\n${child}\n  , document.body);\n}\n`;
    expect(scanPortalChildren("P.tsx", portalled(`    <div>{profile.email}</div>`)).violations).toHaveLength(1);
    expect(scanPortalChildren("P.tsx", portalled(`    <div data-ph-mask="">{profile.email}</div>`)).violations).toEqual([]);
    // A component passed to the portal carries the leak one file further in, so its name comes back for the walk.
    expect(scanPortalChildren("P.tsx", portalled(`    <AccountMenu user={user} />`)).components).toContain("AccountMenu");
    // A child this scan cannot read is reported, not skipped: a portal is outside the mask, so silence here would be a
    // blind spot that stays quiet.
    const opaque = scanPortalChildren("P.tsx", portalled(`    content`)).opaque;
    expect(opaque).toHaveLength(1);
    expect(opaque[0].line).toBe(4);
  });

  it("ignores structural attributes, where a value is not page text", () => {
    const structural = personal(`    <button aria-controls={\`panel-\${id}\`} id={\`row-\${user.email}\`}>Open</button>`);
    expect(scanFileForUnmaskedPersonalText("Panel.tsx", structural)).toEqual([]);
  });
});

describe("every page that is not under the shell", () => {
  it("renders no personal field outside a mask, anywhere in its tree", () => {
    const pages = unmaskedPages();
    // The guard is worthless if the walk finds nothing to check, so the set itself is asserted: today that is the
    // signed-in surfaces that draw their own chrome (/jobs first among them) plus the pre-auth and marketing pages.
    expect(pages.length).toBeGreaterThanOrEqual(20);
    expect(pages.some((p) => p.endsWith("src/app/jobs/page.tsx"))).toBe(true);

    const files = new Set<string>();
    for (const page of pages) for (const file of reachableFrom(page)) files.add(file);
    expect(files.size).toBeGreaterThan(200);

    const violations = [...files]
      .sort()
      .flatMap((file) => scanFileForUnmaskedPersonalText(file, readFileSync(file, "utf8")));

    expect(
      violations.map((v) => `${v.file.replace(`${ROOT}/`, "")}:${v.line} ${v.reason} ${v.text}`),
    ).toEqual([]);
  }, 60000);

  it("renders no personal field outside a mask in what a portal puts in the body", () => {
    const { files, violations, opaque } = portalRoots();
    // The walk is worthless if it found nothing to check: AccountMenu is the file that prints the email, and it is
    // reached only through CmGlobe's portal, which /radar mounts under the shell.
    expect(files.size).toBeGreaterThan(0);
    expect([...files].some((f) => f.endsWith("src/components/shell/AccountMenu.tsx"))).toBe(true);

    expect(
      opaque.map((o) => `${o.file.replace(`${ROOT}/`, "")}:${o.line} portal child is not inline JSX: ${o.text}`),
    ).toEqual([]);

    const all = [
      ...violations,
      ...[...files]
        .sort()
        .flatMap((file) => scanFileForUnmaskedPersonalText(file, readFileSync(file, "utf8"))),
    ];
    expect(all.map((v) => `${v.file.replace(`${ROOT}/`, "")}:${v.line} ${v.reason} ${v.text}`)).toEqual([]);
  }, 60000);
});
