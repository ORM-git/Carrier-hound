/**
 * CareerMonke Navigation & Browser History Offline Guard Suite
 *
 * Statically scans `src/app/` and `src/components/` for `router.replace(` calls
 * and fails on any usage not present in the documented allowlist below.
 * Verifies `docs/navigation-history-policy.md` coverage and tests a negative
 * control snippet through the same scanner/allowlist validator.
 *
 * Run with: npx tsx scripts/test-navigation-history.ts
 * Run negative control: npx tsx scripts/test-navigation-history.ts --negative-control
 */

import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface RouterReplaceAllowlistEntry {
  file: string;
  expectedCount: number;
  /** Each snippet must match EXACTLY this many call sites, so a navigation cannot be swapped for another. */
  requiredSnippets: { snippet: string; count: number }[];
}

export interface RouterReplaceMatch {
  file: string;
  line: number;
  snippet: string;
}

/**
 * Documented allowlist of permitted `router.replace(` usages in `src/app/` and `src/components/`.
 * Every entry MUST have a one-line comment justifying why `replace` (not `push`) is required.
 */
export const ROUTER_REPLACE_ALLOWLIST: RouterReplaceAllowlistEntry[] = [
  // src/app/demo/page.tsx no longer appears here: the demo is public again (owner, 16 Dec 2026 - view job, category,
  // demo, then signup), so the route renders the jobs page instead of replacing history to it. The entry that used to
  // permit that redirect is gone with the redirect; a new router.replace there needs its own documented entry.
  // The LinkedIn save on a dead session sends the reader to /login with the profile as the return path (2 sites):
  // replace, not push, so Back does not land on the profile that just refused the write.
  {
    file: "src/components/profile/MobileProfileSources.tsx",
    expectedCount: 2,
    requiredSnippets: [{ snippet: 'router.replace("/login?returnTo=/profile")', count: 2 }],
  },
  // The sign-in branch (owner, 16 Dec 2026: a signed-in reader whose signup is not finished gets Sign up / View
  // demo). Every redirect replaces rather than push, so Back cannot return to a page that has just decided the reader
  // does not belong on it: no session goes to the login door carrying the reader's own next=, a pending deletion goes
  // to the settings state that explains it, a finished account goes straight to the feed, a paying one goes on to the
  // resume, and a reader who has already been through the demo is continued to pricing without being offered the demo
  // a second time (owner, 16 Dec 2026: after the demo, straight to signup and payment).
  {
    // 18 Dec 2026: a signed-in reader whose destination is Jobs no longer gets the chooser, so three branches now
    // continue to the reader's own destination instead of asking them anything - the failed status read, the resolved
    // Jobs bypass, and the catch. Each is a replace for the same reason as the rest of this file: Back must not return
    // to a page that has just decided the reader belongs somewhere else.
    // 18 Dec 2026: ten, not eight. The four go() calls are visible now that the scan follows the helper, and #2757
    // added two navigations of its own - the deadline's fallback and the loop guard's login door. Lowering the number
    // to match what a text scan could see would have blinded this guard to half the file; the number went up because
    // the file really does navigate from more places.
    // 19 Dec 2026: eight, not seven. The demo funnel's sign-up now exits to the demo's own category chooser instead
    // of to pricing, so the file navigates from one more place (the marked-chooser branch, guarded by the callback's
    // one-shot record). The extra "router.replace(returnTo)" shape is the same navigation seen by the snippet matcher,
    // so that count goes to three with it. This is the file really navigating from one more place, not the guard
    // seeing less.
    //
    // 18 Dec 2026, later: seven, not ten, because three of those navigations stopped being router.replace calls.
    // The deadline's fallback and the loop guard's login door now render a screen with buttons instead of navigating,
    // and the two Jobs branches that leave a misbehaving client (the plan-read timeout and the catch) replace the
    // document through hardNavigate. This count is what the file really does; it went down because the file navigates
    // from fewer places, not because the guard sees less.
    file: "src/app/start/page.tsx",
    expectedCount: 8,
    requiredSnippets: [
      { snippet: "router.replace(`/login?returnTo=", count: 1 },
      { snippet: 'router.replace("/settings?tab=privacy&state=deletion_pending")', count: 1 },
      { snippet: 'router.replace("/jobs")', count: 1 },
      // 19 Dec 2026: the two hand-composed funnel strings are gone. `go(withOnboardingStep(returnTo))` and
      // `go(signupFunnelHref(returnTo))` used to build their destination inline, and building it inline is what nested
      // the chain one level deeper on every pass (owner, live walk: /pricing?next=/onboarding?next=/onboarding?next=...).
      // The scanner follows the pass-through helper, so these are still reviewed as the two navigation sites they are;
      // what changed is that the destination is now composed in one place, and that place is pinned by
      // NAVIGATION_HELPER_POLICY below. Two call sites that cannot be read on their own are a weaker gate than two that
      // can, so the helper file is inspected too rather than trusted.
      { snippet: "router.replace(withOnboardingStep(returnTo))", count: 1 },
      { snippet: "router.replace(freshSignupHref(returnTo))", count: 1 },
      { snippet: "router.replace(returnTo)", count: 3 },
    ],
  },
  // Non-admin SSR guard fallback (2 sites) replaces unauthorized `/admin` entry so Back does not loop
  {
    file: "src/app/admin/layout.tsx",
    expectedCount: 2,
    requiredSnippets: [{ snippet: 'router.replace("/")', count: 2 }],
  },
  // Google-signup Terms gate (4 sites): leaving /auth/accept-terms (already accepted, or sent to /login) must not leave a
  // Back-button trap on the gate page. The gate's own exit after acceptance is a document replace now (18 Dec 2026), so
  // its two soft navigations left this file; the guard should see four, not six.
  {
    file: "src/app/auth/accept-terms/page.tsx",
    expectedCount: 4,
    requiredSnippets: [
      { snippet: 'router.replace("/login")', count: 2 },
      { snippet: "router.replace(`/login?next=${encodeURIComponent(dest)}`)", count: 1 },
      { snippet: "router.replace(`/login?next=${encodeURIComponent(next)}`)", count: 1 },
    ],
  },
  // PKCE/OAuth callback completion removes one-time `/auth/callback` token URL from browser history
  {
    // 18 Dec 2026: the scan now follows a pass-through helper to its callers instead of stopping at the helper's own
    // body, so this file's TWO navigations are both visible. It was allowlisted as one because only the body was seen -
    // the guard was undercounting, not the file.
    file: "src/app/auth/callback/page.tsx",
    expectedCount: 2,
    requiredSnippets: [{ snippet: "router.replace(destination)", count: 1 }, { snippet: "router.replace(startRedirectFor(next))", count: 1 }],
  },
  // Retired Dashboard: legacy /dashboard replaces itself with Jobs (no Back-button trap to a dead page)
  {
    file: "src/app/dashboard/page.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: 'router.replace("/jobs")', count: 1 }],
  },
  // Legacy `/job-detail` redirect shim replaces deprecated route with canonical `/jobs` URL
  {
    file: "src/app/job-detail/page.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: "router.replace(`/jobs${search}`)", count: 1 }],
  },
  // Legacy `/job-search/all` redirect shim replaces deprecated route with canonical `/jobs` URL
  {
    file: "src/app/job-search/all/page.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: "router.replace(target)", count: 1 }],
  },
  // One replace left on `/jobs`: the guest demo's own redirect, where a reader who already has a session and lands on
  // /demo is moved to their own feed, and replace (not push) means Back does not drop them back into a guest tour of a
  // product they already own (owner, 14 Dec).
  //
  // Ten to seven on 18 Dec, and seven to one on 24 Dec 2026: the two state-only filter/reset URL syncs no longer go
  // through the router. They are written with `history.replaceState` (syncAddressBar) because the address has to move
  // on the CLICK, not when the answer lands - a router replace commits only after the new route renders, which on this
  // page waits on the feed request (measured: the old URL stayed for 11 s after a category click). Same path, same
  // replace semantics, no entry added; the count went down because the file now navigates from fewer places.
  {
    file: "src/app/jobs/page.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: 'router.replace("/jobs")', count: 1 }],
  },
  // Already-authenticated auto-redirect and successful password sign-in on `/login` replace the login screen so Back does not revisit it
  {
    file: "src/app/login/page.tsx",
    expectedCount: 1,
    // The post-sign-in auto-redirect is a document replace now (18 Dec 2026), so only the OAuth callback replace is left.
    requiredSnippets: [{ snippet: "router.replace(`/auth/callback?returnTo=${encodeURIComponent(next)}`)", count: 1 }],
  },
  // Successful password reset replaces the one-time reset screen with the post-auth callback
  {
    file: "src/app/auth/reset-password/page.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: 'router.replace("/auth/callback?returnTo=%2Fjobs")', count: 1 }],
  },
  // Completed-account auto-redirect on `/onboarding` replaces protected URL
  {
    file: "src/app/onboarding/page.tsx",
    // 1 since 26 Dec (onboarding spinner): the login guard replaces the document (hardNavigate), because a route change
    // that the server sends back here left the load screen up for ever.
    expectedCount: 1,
    requiredSnippets: [{ snippet: "router.replace(next)", count: 1 }],
  },
  // Unauthenticated mount guard on `/profile` replaces protected URL to prevent Back-button loop
  {
    file: "src/app/profile/page.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: 'router.replace("/login?returnTo=/profile")', count: 1 }],
  },
  // Unauthenticated mount guard on `/radar` replaces protected URL to prevent Back-button loop
  {
    file: "src/app/radar/page.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: 'router.replace("/login?returnTo=/radar")', count: 1 }],
  },
  // Unauthenticated mount guard on `/resume` replaces protected URL to prevent Back-button loop
  {
    file: "src/app/resume/page.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: 'router.replace("/login?returnTo=/resume")', count: 1 }],
  },
  // Unauthenticated mount guard on `/resume/manual` replaces protected URL to prevent Back-button loop
  {
    file: "src/app/resume/manual/page.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: 'router.replace("/login?returnTo=/resume/manual")', count: 1 }],
  },
  // Unauthenticated mount guard on `/settings` replaces protected URL to prevent Back-button loop
  {
    file: "src/app/settings/page.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: 'router.replace("/login?returnTo=/settings")', count: 1 }],
  },
  // Already-authenticated auto-redirect on `/signup`, and signup with an immediate session (email confirmation off), replace /signup
  {
    file: "src/app/signup/page.tsx",
    expectedCount: 2,
    requiredSnippets: [{ snippet: "router.replace(target)", count: 1 }, { snippet: "router.replace(`/auth/callback?returnTo=${encodeURIComponent(next)}`)", count: 1 }],
  },
  // Unauthenticated mount guard on `/tracker` replaces protected URL to prevent Back-button loop.
  // Owner, 17 Dec 2026: a paywall is replaced by the pricing page, so a reader we know is Free who opens /tracker is
  // sent there instead of being shown a lock screen. replace, not push: Back must not return to the tracker that has
  // just decided the reader does not belong on it. The tracker rides along in next=, so a confirmed payment still
  // returns the reader to the page they asked for.
  {
    file: "src/components/tracker/TrackerPageInner.tsx",
    expectedCount: 2,
    requiredSnippets: [{ snippet: "router.replace(`/login?returnTo=${", count: 1 }, { snippet: "router.replace(`/pricing?next=", count: 1 }],
  },
  // `src/components/UserMenu.tsx` had one entry here - its post-sign-out exit. Since 18 Dec 2026 that exit replaces
  // the document (hardNavigate), so the file has no soft navigation left and no allowlist entry: if a router.replace(
  // returns to it, the scan fails and it has to be justified again.
  // The shared Pro exit for the resume routes (owner, 29 Dec 2026: "resume section ko lock kardo"). One component,
  // used by `/resume` and `/resume/manual`, so the gate on one route cannot leave its sibling open: a reader who asks
  // for either with a definitive Free plan is handed to the pricing page, carrying the page they asked for as the way
  // back once payment is confirmed - the tracker's own exit, copied rather than reinvented.
  //
  // replace, not push: Back must not return to a page that has just decided the reader does not belong on it, which is
  // the same reason every other entry in this file gives.
  //
  // It fires only on a read that came back and said Free. An unknown plan serves the page (fail open), so a paying
  // reader whose billing read blips is not sent to buy what they already own; the tracker fails closed here and the
  // divergence is deliberate, recorded in the component.
  {
    file: "src/components/billing/RedirectToPricing.tsx",
    expectedCount: 1,
    // The gate now names itself: `from=resume` is a closed value, so the argument is still one same-site path and
    // one query flag, and /pricing prints one line for it instead of the generic return line (1 Jan 2027).
    requiredSnippets: [{ snippet: "router.replace(`/pricing?next=${encodeURIComponent(next)}${from ? `&from=${from}` : \"\"}`)", count: 1 }],
  },
  // Cross-tab sign-out `storage` listener replaces stale authenticated view with `/login`
  {
    file: "src/components/shell/LoggedInAppShell.tsx",
    expectedCount: 1,
    requiredSnippets: [{ snippet: 'router.replace("/login")', count: 1 }],
  },
];

export interface NavigationHelperFunctionPolicy {
  name: string;
  /** Snippets that must appear inside the function body, in this order. */
  orderedSnippets: string[];
}

export interface NavigationHelperPolicyEntry {
  file: string;
  functions: NavigationHelperFunctionPolicy[];
}

/**
 * Files whose whole job is to compose a destination.
 *
 * A reviewed `router.replace(helper(x))` call site is only as reviewed as the helper. Anyone can add a fourth return
 * path inside `signupFunnelHref` and no call site would look different, which is exactly the hole that opening the
 * allowlist to helper calls would otherwise cut. So the helper's own definitions are pinned here: each function, the
 * destinations it produces, and the order it composes them in.
 *
 * The order is the point, not decoration. Since 27 Dec 2026 (owner, app chat: "Matches setup pehele") the funnel is
 * matches setup outside, payment inside, then the destination - `withOnboardingStep(withPricingStep(safe))`, with an
 * arrival that is already the setup step getting payment queued in its own `next` rather than a second setup level.
 * Swapping those two calls still compiles, still returns a plausible URL, and sends a reader to the payment screen
 * before they have set up their matches. A set of snippets would accept the swap; a sequence does not, and the pin
 * names one order only - the negative control below is the payment-first composition the product ran until 27 Dec,
 * which must be rejected. The idempotence guard is pinned the same way: `pathOf(safe) !== "/onboarding"` must come
 * before either wrap, or composing twice nests the chain again and this file stops doing the one thing it exists for.
 */
export const NAVIGATION_HELPER_POLICY: NavigationHelperPolicyEntry[] = [
  {
    file: "src/lib/navigation/nextChain.ts",
    functions: [
      {
        name: "withOnboardingStep",
        orderedSnippets: [
          'pathOf(safe) === "/onboarding"',
          "return `/onboarding?next=${encodeURIComponent(safe)}`;",
        ],
      },
      {
        name: "withPricingStep",
        orderedSnippets: [
          'pathOf(safe) === "/pricing"',
          "return `/pricing?next=${encodeURIComponent(safe)}`;",
        ],
      },
      {
        name: "signupFunnelHref",
        orderedSnippets: [
          'pathOf(safe) !== "/onboarding"',
          "return withOnboardingStep(withPricingStep(safe));",
          'params.set("next", withPricingStep(next));',
        ],
      },
      {
        name: "freshSignupHref",
        orderedSnippets: [
          'pathOf(destination) === "/pricing"',
          "return categoryStepHref(isFeed ? target : signupFunnelHref(target));",
        ],
      },
    ],
  },
];

/**
 * Checks one helper file against its policy: every pinned function still exists, still contains the snippets that say
 * which destination it produces, and still contains them in the order that makes the funnel the funnel.
 */
export function inspectNavigationHelperFile(repoRoot: string, entry: NavigationHelperPolicyEntry): string[] {
  const violations: string[] = [];
  const abs = path.resolve(repoRoot, entry.file);
  if (!fs.existsSync(abs)) return [`Navigation helper file is missing: ${entry.file}`];
  const content = fs.readFileSync(abs, "utf8");
  const sourceFile = ts.createSourceFile(entry.file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const norm = (t: string) => t.replace(/\s+/g, " ").trim();

  for (const fn of entry.functions) {
    let bodyText = "";
    (function visit(node: ts.Node) {
      if (bodyText) return;
      if (ts.isFunctionDeclaration(node) && node.name && node.name.text === fn.name && node.body) {
        bodyText = norm(node.body.getText(sourceFile));
      }
      ts.forEachChild(node, visit);
    })(sourceFile);

    if (!bodyText) {
      violations.push(`${entry.file} no longer defines ${fn.name}()`);
      continue;
    }

    let cursor = -1;
    for (const snippet of fn.orderedSnippets) {
      const needle = norm(snippet);
      const at = bodyText.indexOf(needle);
      if (at === -1) {
        violations.push(`${entry.file}: ${fn.name}() no longer contains "${needle}"`);
        cursor = -1;
        break;
      }
      if (at < cursor) {
        violations.push(`${entry.file}: ${fn.name}() composes its destination out of order - "${needle}" now comes before what used to precede it`);
        break;
      }
      cursor = at;
    }
  }

  return violations;
}

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx"]);

function toPosixRelative(repoRoot: string, absPath: string): string {
  return path.relative(repoRoot, absPath).split(path.sep).join("/");
}

function collectSourceFiles(dirs: string[]): string[] {
  const files: string[] = [];

  function walk(dirPath: string) {
    if (!fs.existsSync(dirPath)) return;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next" || entry.name === "out") continue;
        walk(fullPath);
      } else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
        files.push(fullPath);
      }
    }
  }

  for (const dir of dirs) {
    walk(dir);
  }
  return files.sort();
}

export function findRouterReplaceInSource(fileRelPath: string, content: string): RouterReplaceMatch[] {
  const matches: RouterReplaceMatch[] = [];
  const kind = fileRelPath.endsWith(".tsx") || fileRelPath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(fileRelPath, content, ts.ScriptTarget.Latest, true, kind);

  // A file may wrap its navigation in a local helper - `const go = (path) => router.replace(path)` - and then call it
  // from the branches. Scanning only for `router.replace(` makes those calls invisible, and the guard's coverage
  // silently halves: the count can be lowered to match and the build goes green while half the navigations in the file
  // stop being reviewed. So the helper is resolved instead of ignored: a call to it is reported as the navigation it
  // performs, and its own body is not counted twice.
  const helperNames = new Set<string>();
  const helperBodies = new Map<string, ts.Node>();
  function collectHelpers(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const init = node.initializer;
      const fn = ts.isArrowFunction(init) || ts.isFunctionExpression(init) ? init : null;
      const body = fn ? fn.body : null;
      // A pass-through helper takes ONE destination and navigates to it. A helper that takes more (a supabase client, a
      // user id, a destination) is doing work of its own and its body already contains the router.replace the scan
      // counts; treating its callers as navigations too would count each one twice and rewrite the snippet wrongly.
      const singleDestination = fn !== null && fn.parameters.length === 1;
      const oneReplace = body ? body.getText(sourceFile).split("router.replace(").length - 1 === 1 : false;
      if (body && singleDestination && oneReplace) {
        helperNames.add(node.name.text);
        helperBodies.set(node.name.text, body);
      }
    }
    ts.forEachChild(node, collectHelpers);
  }
  collectHelpers(sourceFile);
  // An arrow that calls router.replace is only a helper if something calls it; otherwise it is just a navigation site
  // and counting its callers would double-count nothing while hiding the site itself.
  for (const name of Array.from(helperNames)) {
    let called = false;
    (function findCall(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) called = true;
      ts.forEachChild(node, findCall);
    })(sourceFile);
    if (!called) {
      helperNames.delete(name);
      // Its body is a navigation site after all - keep it counted rather than skipped.
      helperBodies.delete(name);
    }
  }

  function report(node: ts.Node, text: string) {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    matches.push({ file: fileRelPath, line: line + 1, snippet: text.replace(/\s+/g, " ").trim() });
  }

  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const expr = node.expression;
      if (
        expr.name.text === "replace" &&
        ts.isIdentifier(expr.expression) &&
        expr.expression.text === "router"
      ) {
        // The helper's own body is the indirection, not a navigation site; its callers are counted instead.
        const insideHelper = Array.from(helperBodies.values()).some((b) => node.getStart(sourceFile) >= b.getStart(sourceFile) && node.getEnd() <= b.getEnd());
        if (!insideHelper) report(node, node.getText(sourceFile));
      }
    }
    // A call to the local helper counts as the navigation it performs, written as the router.replace it resolves to so
    // the allowlist's snippets keep matching without being rewritten.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && helperNames.has(node.expression.text)) {
      report(node, `router.replace(${node.arguments.map((a) => a.getText(sourceFile)).join(", ")})`);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return matches;
}

export function scanRouterReplaceDirectory(repoRoot: string, scanSubdirs = ["src/app", "src/components"]): RouterReplaceMatch[] {
  const targetDirs = scanSubdirs.map((d) => path.resolve(repoRoot, d));
  const files = collectSourceFiles(targetDirs);
  const allMatches: RouterReplaceMatch[] = [];

  for (const absFile of files) {
    const rel = toPosixRelative(repoRoot, absFile);
    const content = fs.readFileSync(absFile, "utf8");
    if (!content.includes("router") || !content.includes("replace")) continue;
    allMatches.push(...findRouterReplaceInSource(rel, content));
  }

  return allMatches;
}

export function validateRouterReplaceMatches(
  matches: RouterReplaceMatch[],
  allowlist: RouterReplaceAllowlistEntry[] = ROUTER_REPLACE_ALLOWLIST
): { violations: string[]; matchedTotal: number } {
  const byFile = new Map<string, RouterReplaceMatch[]>();
  for (const m of matches) {
    const list = byFile.get(m.file) ?? [];
    list.push(m);
    byFile.set(m.file, list);
  }

  const allowMap = new Map<string, RouterReplaceAllowlistEntry>();
  for (const entry of allowlist) {
    allowMap.set(entry.file, entry);
  }

  const violations: string[] = [];

  for (const [file, fileMatches] of byFile.entries()) {
    const entry = allowMap.get(file);
    if (!entry) {
      for (const m of fileMatches) {
        violations.push(`Unallowlisted router.replace( in ${file}:${m.line} -> ${m.snippet}`);
      }
      continue;
    }

    if (fileMatches.length > entry.expectedCount) {
      violations.push(
        `Unexpected extra router.replace( call in ${file}: found ${fileMatches.length}, allowlisted ${entry.expectedCount}`
      );
    }

    const norm = (t: string) => t.replace(/\s+/g, " ");
    for (const m of fileMatches) {
      const normalizedSnippet = norm(m.snippet);
      const recognized = entry.requiredSnippets.some((req) => normalizedSnippet.includes(norm(req.snippet)));
      if (!recognized) {
        violations.push(
          `Unrecognized router.replace( argument in ${file}:${m.line} -> ${m.snippet}`
        );
      }
    }
    // Every snippet must match EXACTLY its allowlisted count. Presence alone is not enough: without the count, one
    // navigation can be deleted and another added with the same text, the file's total stays the same, every snippet
    // still matches, and the guard reports nothing. That swap is the case this dimension exists for.
    for (const req of entry.requiredSnippets) {
      const found = fileMatches.filter((m) => norm(m.snippet).includes(norm(req.snippet))).length;
      if (found !== req.count) {
        violations.push(
          `Snippet count drift in ${file}: "${req.snippet}" matched ${found} call site(s), allowlisted ${req.count}`
        );
      }
    }
  }

  return { violations, matchedTotal: matches.length };
}

function main() {
  const repoRoot = path.resolve(__dirname, "..");
  const isNegativeControl = process.argv.includes("--negative-control");

  console.log("================================================================================");
  console.log("TEST SUITE: Navigation & Browser History Offline Guard");
  console.log("================================================================================\n");

  let passed = 0;
  let failed = 0;

  function check(desc: string, fn: () => void) {
    try {
      fn();
      console.log(`  [PASS] ${desc}`);
      passed++;
    } catch (err: any) {
      console.error(`  [FAIL] ${desc}: ${err?.message || err}`);
      failed++;
    }
  }

  const realMatches = scanRouterReplaceDirectory(repoRoot);

  if (isNegativeControl) {
    // Inject a synthetic violation into the same scanner and validator code path
    const synthetic = findRouterReplaceInSource(
      "src/app/synthetic-violation/page.tsx",
      `export function Synthetic() { router.replace("/dashboard"); }`
    );
    const { violations } = validateRouterReplaceMatches([...realMatches, ...synthetic]);
    console.log(`[NEGATIVE CONTROL] Injected synthetic violation -> caught ${violations.length} violation(s):`);
    violations.forEach((v) => console.log(`  - ${v}`));
    process.exit(violations.length > 0 ? 1 : 0);
  }

  // 1. No unallowlisted or unapproved router.replace( usages in src/app/ or src/components/
  check("All router.replace( usages in src/app/ and src/components/ match documented allowlist", () => {
    const { violations, matchedTotal } = validateRouterReplaceMatches(realMatches);
    assert.strictEqual(
      violations.length,
      0,
      `Found unauthorized router.replace( calls:\n  ${violations.join("\n  ")}`
    );
    const allowlistExpectedSum = ROUTER_REPLACE_ALLOWLIST.reduce((acc, e) => acc + e.expectedCount, 0);
    assert.strictEqual(
      matchedTotal,
      allowlistExpectedSum,
      `Allowlist drift detected: scanned ${matchedTotal} router.replace( calls, expected ${allowlistExpectedSum}`
    );
  });

  // 2. Every allowlist entry matches actual source file and count (prevents stale allowlist entries)
  check("Allowlist entries are non-empty, accurate, and have non-empty snippet matchers", () => {
    assert.ok(ROUTER_REPLACE_ALLOWLIST.length >= 15, "Expected all 15 allowlisted files");
    const byFile = new Map<string, RouterReplaceMatch[]>();
    for (const m of realMatches) {
      const list = byFile.get(m.file) ?? [];
      list.push(m);
      byFile.set(m.file, list);
    }

    for (const entry of ROUTER_REPLACE_ALLOWLIST) {
      assert.ok(entry.requiredSnippets.length > 0, `Allowlist entry ${entry.file} missing requiredSnippets`);
      const actual = byFile.get(entry.file) ?? [];
      assert.strictEqual(
        actual.length,
        entry.expectedCount,
        `Stale allowlist count for ${entry.file}: expected ${entry.expectedCount}, found ${actual.length}`
      );
    }
  });

  // 3. Policy doc exists and covers all allowlisted files
  check("docs/navigation-history-policy.md exists and documents every allowlisted file", () => {
    const docPath = path.resolve(repoRoot, "docs", "navigation-history-policy.md");
    assert.ok(fs.existsSync(docPath), "Missing docs/navigation-history-policy.md");
    const docText = fs.readFileSync(docPath, "utf8");
    assert.ok(docText.includes("router.replace"), "Policy doc must explain router.replace policy");
    assert.ok(docText.includes("router.push"), "Policy doc must explain router.push policy");
    assert.ok(docText.includes("window.history"), "Policy doc must audit window.history usages");

    for (const entry of ROUTER_REPLACE_ALLOWLIST) {
      assert.ok(
        docText.includes(entry.file),
        `Policy doc is missing audit table entry for ${entry.file}`
      );
    }
    // The helper files are part of the policy now, so the doc has to name them too: a destination composed in a file
    // the policy document does not mention is the same blind spot in a different place.
    for (const entry of NAVIGATION_HELPER_POLICY) {
      assert.ok(
        docText.includes(entry.file),
        `Policy doc is missing the navigation helper entry for ${entry.file}`
      );
    }
  });

  // 3b. The helpers a reviewed call site delegates to are pinned themselves: destination, and order.
  check("Navigation helpers compose the pinned destinations, in the pinned order", () => {
    const violations = NAVIGATION_HELPER_POLICY.flatMap((entry) => inspectNavigationHelperFile(repoRoot, entry));
    assert.strictEqual(violations.length, 0, `Navigation helper policy violations:\n  ${violations.join("\n  ")}`);
  });

  // 3c. The helper pin has to bite, in the direction that matters now. The funnel composes matches setup outside
  // payment since 27 Dec 2026, so the composition this dimension must reject is the payment-first one the product ran
  // until that day. A pin that accepted both orders would not notice the next change to it either, so the pin is
  // checked for naming one order and the payment-first composition is checked for being rejected.
  check("Helper inspection rejects a funnel that composes payment outside setup, and the pin names only the live order", () => {
    const pinned =
      NAVIGATION_HELPER_POLICY.flatMap((entry) => entry.functions)
        .find((fn) => fn.name === "signupFunnelHref")
        ?.orderedSnippets.join("\n") ?? "";
    assert.ok(
      pinned.includes("withOnboardingStep(withPricingStep("),
      "the funnel pin must name matches setup outside payment"
    );
    assert.ok(
      !pinned.includes("withPricingStep(withOnboardingStep("),
      "a pin that also accepts the payment-first composition cannot notice the order changing again"
    );

    const paymentFirst = inspectNavigationHelperFile(repoRoot, {
      file: "src/lib/navigation/nextChain.ts",
      functions: [
        {
          name: "signupFunnelHref",
          orderedSnippets: [
            'pathOf(safe) === "/pricing"',
            "return withPricingStep(withOnboardingStep(safe));",
          ],
        },
      ],
    });
    assert.ok(
      paymentFirst.some((v) => v.includes("out of order") || v.includes("no longer contains")),
      "Helper inspection must reject the payment-first composition the product ran before 27 Dec 2026"
    );
  });

  // 4. Negative control verification via the exact scanner + validator code path
  check("Scanner + validator rejects an unallowlisted router.replace( in a new component", () => {
    const injected = findRouterReplaceInSource(
      "src/components/UnapprovedRedirectCard.tsx",
      `
      "use client";
      export function UnapprovedRedirectCard({ router }: { router: { replace: (u: string) => void } }) {
        return <button onClick={() => router.replace("/pricing")}>Upgrade</button>;
      }
      `
    );
    assert.strictEqual(injected.length, 1, "AST scanner must detect router.replace( in synthetic component");
    const result = validateRouterReplaceMatches([...realMatches, ...injected]);
    assert.ok(
      result.violations.some((v) => v.includes("src/components/UnapprovedRedirectCard.tsx")),
      "Validator must fail on unallowlisted router.replace( in synthetic file"
    );
  });

  // 5. Extra unauthorized router.replace( inside an already-allowlisted file also fails
  check("Scanner + validator rejects an extra unreviewed router.replace( inside an allowlisted file", () => {
    const extraInJobs = findRouterReplaceInSource(
      "src/app/dashboard/page.tsx",
      `function onCardClick(router: any) { router.replace("/tracker"); }`
    );
    const result = validateRouterReplaceMatches([...realMatches, ...extraInJobs]);
    assert.ok(
      result.violations.some(
        (v) => v.includes("src/app/dashboard/page.tsx") && v.includes("Unexpected extra router.replace(")
      ),
      "Validator must reject unexpected additional router.replace( inside an allowlisted file"
    );
  });

  // 6. A swap is the case the snippet counts exist for: delete one allowlisted navigation and add a different one, so
  // the file's total is unchanged, every remaining snippet still matches, and only the per-snippet count can see it.
  check("Validator rejects a swap that removes one navigation and adds another in the same file", () => {
    const startFile = "src/app/start/page.tsx";
    const startMatches = realMatches.filter((m) => m.file === startFile);
    const removed = startMatches.find((m) => m.snippet.includes("router.replace(returnTo)"));
    assert.ok(removed, "Fixture requires a router.replace(returnTo) site in the allowlisted /start page");
    const swapped = [
      ...realMatches.filter((m) => m !== removed),
      // The replacement is a legitimate-looking navigation using a snippet that is ALREADY allowlisted for this file,
      // so "unrecognized argument" cannot be what catches it - only the count can.
      { file: startFile, line: removed!.line, snippet: 'router.replace("/jobs")' },
    ];
    const result = validateRouterReplaceMatches(swapped);
    assert.ok(
      result.violations.some((v) => v.includes(startFile) && v.includes("Snippet count drift")),
      "Validator must reject a swap via the per-snippet count, not only via an unrecognized argument"
    );
  });

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main();
}
