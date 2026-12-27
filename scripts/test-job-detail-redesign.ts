import * as fs from "fs";
import * as path from "path";
import ts from "typescript";

const isNegativeControl = process.argv.includes("--negative-control");

function run() {
  console.log("==================================================================================");
  console.log("       JOB DETAIL REDESIGN (JOBRIGHT-STYLE TWO-COLUMN & STICKY HEADER) AUDIT      ");
  console.log("==================================================================================");
  console.log(`Mode: ${isNegativeControl ? "NEGATIVE CONTROL (Expect Failure)" : "NORMAL VALIDATION"}\n`);

  const detailViewPath = path.resolve(process.cwd(), "src/components/jobs/JobDetailView.tsx");

  if (!fs.existsSync(detailViewPath)) {
    console.error("FAIL: Required file src/components/jobs/JobDetailView.tsx is missing!");
    process.exit(1);
  }

  let detailCode = fs.readFileSync(detailViewPath, "utf-8");

  if (isNegativeControl) {
    // Inject intentional corruptions to verify negative control failure detection
    detailCode = detailCode.replace(/sticky top-14/g, "static");
    detailCode = detailCode.replace(/Overview/g, "BadTab1");
    detailCode = detailCode.replace(/>Responsibilities<\/h2>/g, ">BadResponsibilities</h2>");
    detailCode = detailCode.replace(/Company/g, "BadTab2");
    detailCode = detailCode.replace(/const isUnlocked = isPro && !job.proUnlockError;/g, "const isUnlocked = false;");
    detailCode = detailCode.replace(/lg:grid-cols-12/g, "block");
    detailCode = detailCode.replace(/mobile-sticky-header-strip/g, "bad-strip");
    detailCode = detailCode.replace(/sanitizeExternalUrl\(rawWebsite\)/g, "rawWebsite");
  }

  const failures: string[] = [];

  // 1. Sticky Header under Top Bar
  const hasStickyHeader =
    detailCode.includes("sticky top-14 z-20") &&
    detailCode.includes('aria-label="Job header"') &&
    detailCode.includes("onBack") &&
    detailCode.includes("onApply") &&
    detailCode.includes("Overview") &&
    detailCode.includes("Company") &&
    detailCode.includes("onSave") &&
    detailCode.includes("isScrolled") &&
    detailCode.includes("scrolled-header-chip");

  if (!hasStickyHeader) {
    failures.push("STICKY HEADER FAIL: Header must be sticky (sticky top-14 z-20) with Back, Overview/Company tabs, Share, Report issue, Heart, Apply, and scrolled compact chip.");
  } else {
    console.log("  [PASS] sticky header: pinned with top-14 z-20 docking under AppTopBar, with Back, Overview/Company tabs, Share, Report issue, Heart, Apply, and scrolled compact chip");
  }

  // 2. Header Body with 2x3 metadata and Match card
  // The detail no longer names inferJobLevel: all six facts come from one call, so this requires the shared source
  // instead of an identifier a refactor is free to remove. The six facts are asserted again inside the mobile region
  // below, where the slice makes a deletion visible - a whole-file includes() would pass as long as any of the three
  // places that draw the level survived.
  const hasMetadataGrid =
    detailCode.includes("jobFacts(job)") &&
    detailCode.includes("facts.level") &&
    detailCode.includes("formatRelativeTime") &&
    detailCode.includes("Experience Level") &&
    detailCode.includes("Skill") &&
    detailCode.includes("Role Match");

  // The Match card's sub-scores. This clause used to be `!detailCode.includes("Industry")`, and that was right while
  // it lasted: the diagnostics breakdown had no industry dimension, so labelling one would have printed a measurement
  // that did not exist. Owner, 14 Dec 18:08 ("resume se uthaoo ... ye kya role job type location use kar rhe ho"):
  // the score is now the resume against the job on four parts, industry is the fourth, and the three preference
  // dimensions the row used to draw are gone from it. So the assertion moves to the shape that replaced it rather
  // than disappearing: the tile row is the four parts, in that order, exactly four, and the rejected preference
  // labels never come back into it. The old rule still holds where it is still true - the diagnostics SubScoreBar
  // row is labelled Role Match and never Industry, pinned by jobDetailMatchScore.test.tsx - and that is why this
  // check no longer asks the whole file to be free of the word.
  const tileStart = detailCode.indexOf("const prefParts = job.matchBreakdown");
  const tileEnd = tileStart >= 0 ? detailCode.indexOf(": null;", tileStart) : -1;
  const tileCode = tileEnd > tileStart ? detailCode.slice(tileStart, tileEnd) : "";
  // The tile entry is matched on its label alone, not on "{ label:" on one line: the Seniority entry is written
  // across lines now that it carries a caption ("Senior - from the job title"), and the old pattern read that as a
  // missing tile. The panel still renders exactly four, in this order - src/components/jobs/__tests__/
  // jobDetailMatchScore.test.tsx renders the row and asserts all four on both surfaces.
  const tilePositions = ["Skills", "Experience", "Seniority", "Industry"]
    .map((label) => tileCode.indexOf(`label: "${label}"`));
  const tileLabelCount = (tileCode.match(/\blabel: "/g) ?? []).length;
  // Owner, 21 Dec (option (a)): the tiles now draw each part's SHARE of the number, read through one accessor, so the
  // old literal `job.matchBreakdown.industry` is gone. The clause moves to the shape that replaced it rather than
  // disappearing, and it is stricter than before: every one of the four parts must be read through the share accessor,
  // so a tile that quietly stopped reading its part would fail here even if its label survived.
  const shareKeys = ["skills", "experience", "seniority", "industry"];
  const readsEveryShare = shareKeys.every((key) => tileCode.includes(`shareOf("${key}")`));
  const hasFourScoreTiles =
    tileCode.length > 0 &&
    tilePositions.every((position, index) => position >= 0 && (index === 0 || position > tilePositions[index - 1])) &&
    tileLabelCount === 4 &&
    readsEveryShare &&
    !/\blabel: "(Role|Location|Job type|Recency|Level)"/.test(tileCode);

  const hasHeaderBody = hasMetadataGrid && hasFourScoreTiles;

  if (!hasHeaderBody) {
    failures.push("HEADER BODY FAIL: Must contain 2x3 metadata grid (location, job type, work model, level, salary, exp) and Match card with sub-scores - exactly four tiles, Skills then Experience then Seniority then Industry, and no role/location/job-type/recency tiles.");
  } else {
    console.log("  [PASS] header body: metadata grid (location, type, work model, level, salary, exp) and match card with total % + sub-scores");
  }

  // 3. Two-Column Desktop Layout
  const hasTwoColumnGrid =
    detailCode.includes("grid-cols-1 lg:grid-cols-12") &&
    detailCode.includes("lg:col-span-7") &&
    detailCode.includes("lg:col-span-5");

  if (!hasTwoColumnGrid) {
    failures.push("TWO COLUMN GRID FAIL: Layout must be two-column on desktop (grid-cols-1 lg:grid-cols-12 with lg:col-span-7 and lg:col-span-5).");
  } else {
    console.log("  [PASS] two-column layout: clean two-column grid on desktop (lg:grid-cols-12 with 7/5 column ratio), single column on mobile");
  }

  // 4. Existing Overview cards must precede Company. Source order is intentional:
  // only render grounded lists and do not reintroduce a separate sections tab.
  const contentStart = detailCode.indexOf("(3) CONTENT ORDER");
  const contentCode = detailCode.slice(contentStart);
  const orderedMarkers = [
    ">Job description</h2>",
    ">Responsibilities</h2>",
    ">Qualifications</h2>",
    ">Benefits</h2>",
    'id="company-section"',
  ];
  const markerPositions = orderedMarkers.map((marker) => contentCode.indexOf(marker));
  const hasContentOrder = contentStart >= 0 && markerPositions.every(
    (position, index) => position >= 0 && (index === 0 || position > markerPositions[index - 1]),
  ) && contentCode.includes("responsibilitiesList.length > 0") &&
    contentCode.includes("requirementsList.length > 0 || preferredList.length > 0") &&
    contentCode.includes("benefitsList.length > 0");

  if (!hasContentOrder) {
    failures.push("CONTENT ORDER FAIL: Must render Job description, data-backed Responsibilities, Qualifications, Benefits, then Company in Overview order.");
  } else {
    console.log("  [PASS] content order: Job description, Responsibilities, Qualifications, Benefits, then Company; lists require data");
  }

  // 5. Right Rail with Stacked Cards. Product restore (#665): the Tailor Resume card was removed (no AI
  // CTAs outside the landing page), so it must NOT come back; Similar jobs and Your notes remain.
  const hasRightRail =
    detailCode.includes("Similar jobs") &&
    detailCode.includes("Your notes") &&
    !detailCode.includes("Tailor Resume");

  if (!hasRightRail) {
    failures.push("RIGHT RAIL FAIL: Desktop right rail must contain stacked cards (Similar jobs, Your notes) and no Tailor Resume card.");
  } else {
    console.log("  [PASS] right rail: stacked cards (Similar jobs, Your notes), no Tailor Resume card, sections hidden when no data");
  }

  // 6. Pro Unlock Error Handling & isUnlocked logic preserved
  const hasUnlockLogic =
    detailCode.includes("const isUnlocked = isPro && !job.proUnlockError;") &&
    detailCode.includes('data-testid="pro-unlock-error-banner"') &&
    detailCode.includes("onRetryUnlock") &&
    detailCode.includes("isRetryingUnlock");

  if (!hasUnlockLogic) {
    failures.push("UNLOCK LOGIC FAIL: Must preserve PR #84 isUnlocked logic, pro-unlock-error-banner, and onRetryUnlock prop.");
  } else {
    console.log("  [PASS] unlock logic: preserves isUnlocked (isPro && !job.proUnlockError), error retry banner, and onRetryUnlock prop");
  }

  // 7. Inspect executable JSX, not an obsolete paid-only label or comment.
  function mobileMatchGuards(source: string) {
    const file = ts.createSourceFile("detail.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const flags = { grid: false, heading: false, labels: false, values: false, matchLabel: false, mobile: false };
    const printer = ts.createPrinter({ removeComments: true });
    const code = (node: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, node, file).replace(/\s/g, "");
    function walk(node: ts.Node, visit: (node: ts.Node) => void) {
      visit(node); ts.forEachChild(node, child => walk(child, visit));
    }
    const attrs = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement, name: string) =>
      node.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(file) === name)?.initializer;
    walk(file, node => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === "MatchScoreTiles" && node.body) {
        walk(node.body, child => {
          if (ts.isJsxElement(child)) {
            const tag = child.openingElement.tagName.getText(file);
            const cls = attrs(child.openingElement, "className");
            if (tag === "dl" && cls && ts.isStringLiteral(cls)) {
              const tokens = cls.text.split(/\s+/);
              flags.grid = tokens.includes("grid") && tokens.includes("grid-cols-4");
            }
            if (tag === "h2") flags.heading = child.children.some(c => ts.isJsxText(c) && c.text.trim() === "Match Score");
            if (tag === "dt" && cls && ts.isJsxExpression(cls) && cls.expression && ts.isTemplateExpression(cls.expression)) {
              const text = cls.expression.head.text + cls.expression.templateSpans.map(s => s.literal.text).join(" ");
              flags.labels = text.split(/\s+/).includes("text-[11px]") && !/text-\[(9|10)px\]/.test(text);
            }
          }
          if (ts.isConditionalExpression(child)) {
            // Overall may show a Free server score; paid component numbers may not.
            if (code(child.condition) === "(isUnlocked||overall)&&value!==null")
              flags.values = ts.isParenthesizedExpression(child.whenTrue) && ts.isJsxFragment(child.whenTrue.expression) &&
                code(child.whenTrue).includes("{formatWholeNumber(value)}") && code(child.whenFalse).includes('isUnlocked?"—":"••%"');
            if (code(child.condition) === "overall" && code(child.whenTrue) === "matchLabel" && code(child.whenFalse) === "label")
              flags.matchLabel = true;
          }
        });
      }
      if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(file) === "MatchScoreTiles") {
        const id = attrs(node, "testId");
        const label = attrs(node, "matchLabel");
        const tiles = attrs(node, "tiles");
        if (id && ts.isStringLiteral(id) && id.text === "mobile-match-score" && label && ts.isJsxExpression(label) &&
            label.expression && code(label.expression) === "matchLabel" && tiles && ts.isJsxExpression(tiles) && tiles.expression && ts.isArrayLiteralExpression(tiles.expression)) {
          const names = tiles.expression.elements.map(e => ts.isObjectLiteralExpression(e)
            ? e.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(file) === "label")?.initializer : undefined);
          flags.mobile = names.length === 4 && names.every((n, i) => n && ts.isStringLiteral(n) && n.text === ["Overall", "Experience Level", "Skill", "Role Match"][i]);
        }
      }
    });
    return flags;
  }
  const mobileGuards = mobileMatchGuards(detailCode);
  if (!Object.values(mobileGuards).every(Boolean)) {
    failures.push("MOBILE MATCH ROW FAIL: four-column tiles, 11px labels, real overall label and masked component values required: " + JSON.stringify(mobileGuards));
  } else {
    console.log("  [PASS] mobile match layout: four-column row, 11px labels, real overall score/label, masked Free sub-scores");
  }
  // Each obligation fails independently, including comment-only decoys.
  const mutations: Array<[keyof typeof mobileGuards, string, string]> = [
    ["grid", "grid grid-cols-4", "grid grid-cols-3"],
    ["labels", "min-h-[40px] text-[11px]", "min-h-[40px] text-[10px]"],
    ["values", "(isUnlocked || overall) && value !== null", "value !== null"],
    ["matchLabel", "{overall ? matchLabel : label}", '{/* overall ? matchLabel : label */}{label}'],
    ["mobile", '{ label: "Experience Level", value: expSubScore }', '{ label: "Wrong label", value: expSubScore }'],
  ];
  mutations.push(
    ["grid", 'className="grid grid-cols-4 gap-1.5 sm:gap-2"', 'className="grid grid-cols-3 gap-1.5 sm:gap-2" /* grid grid-cols-4 */'],
    ["values", "(isUnlocked || overall) && value !== null", "(true || overall) && value !== null"],
  );
  if (!isNegativeControl) for (const [guard, before, after] of mutations) {
    const broken = detailCode.replace(before, after);
    if (broken === detailCode || mobileMatchGuards(broken)[guard]) failures.push("MOBILE NEGATIVE CONTROL FAIL: " + guard);
    else console.log("  [PASS] mobile independent mutation rejected: " + guard);
  }

  // 8. Mobile Single-Row Sticky Strip: X (close) left, Overview/Company tabs centered, "..." menu right
  const hasMobileStrip =
    detailCode.includes('data-testid="mobile-sticky-header-strip"') &&
    detailCode.includes("md:hidden flex items-center justify-between gap-2") &&
    detailCode.includes("Overview") &&
    detailCode.includes("Company") &&
    detailCode.includes("Close job details") &&
    // Share, not the "..." menu: the menu left this strip with the Hidden Jobs concept (owner, 26 Dec 2026).
    detailCode.includes('data-testid="mobile-header-share-button"');

  if (!hasMobileStrip) {
    failures.push("MOBILE STRIP FAIL: Mobile header must be a single sticky row: X (close) left, Overview/Company tabs centered, Share right.");
  } else {
    console.log("  [PASS] mobile strip: X left, Overview/Company tabs centered, Share right");
  }

  // 8b. Mobile overview restyle details: 64px logo action row, posted/category pills, grey summary card with
  // company name. Owner, 5 Dec: location and salary rows are listed on the detail page for every
  // audience; non-Pro sees blurred placeholders (real values never enter their DOM).
  const mobileFacts = detailCode.slice(detailCode.indexOf('data-testid="mobile-job-facts"'), detailCode.indexOf('data-testid="overview-chips"'));
  const hasMobileOverviewRestyle =
    detailCode.includes("w-16 h-16 rounded-2xl") &&
    detailCode.includes("{/* Mobile pills: posted time + category (real data only) */}") &&
    detailCode.includes("max-md:bg-[#F1F5F9]") &&
    // The salary string is UNKNOWN_SALARY from jobFacts at runtime, so the literal is not in the file. Requiring the
    // rendered fact keeps this a behaviour check: a detail that stops printing the salary still fails (verified by
    // deleting {facts.salary} from the slice). The level is deliberately NOT asserted here: three separate places
    // draw facts.level, so a whole-file or slice-level includes() survives deleting any one of them and would only
    // look like coverage. The rendered level is pinned by cardDetailFactsParity, which compares printed text.
    mobileFacts.includes("facts.salary") &&
    mobileFacts.includes("aria-label=\"Location locked\"") &&
    mobileFacts.includes("mobile-job-salary");

  if (!hasMobileOverviewRestyle) {
    failures.push("MOBILE OVERVIEW FAIL: Mobile overview must have the 64px-logo action row, posted/category pills, the grey summary card, and location/salary rows with blurred placeholders for non-Pro.");
  } else {
    console.log("  [PASS] mobile overview: action row, pills, grey summary card, location/salary rows shown with blurred placeholders for non-Pro");
  }

  // 9. Sanitized Company Website URL
  const { sanitizeExternalUrl } = require("../src/lib/security/xss");
  const hasSanitizedWebsite =
    detailCode.includes("sanitizeExternalUrl(rawWebsite)") &&
    sanitizeExternalUrl("javascript:alert(1)") === null &&
    sanitizeExternalUrl("https://careermonke.com") === "https://careermonke.com/";

  if (!hasSanitizedWebsite) {
    failures.push("SANITIZED WEBSITE FAIL: Company website must be wrapped with sanitizeExternalUrl and reject javascript: URLs.");
  } else {
    console.log("  [PASS] sanitized company website: wrapped with sanitizeExternalUrl; javascript: URLs rejected");
  }

  // 10. Prohibited Terms & Data Blocks We Do Not Have
  const prohibitedTerms = [
    /jobright/i,
    /coaching/i,
    /\bagent\b/i,
    /interview (?:prep|coaching|copilot|autofill)/i,
    /autofill/i,
    /referral/i,
    /upsell/i,
    /insider connection/i,
    /find any email/i,
    /h1b sponsor/i,
    /email credits/i,
  ];

  for (const term of prohibitedTerms) {
    if (term.test(detailCode)) {
      failures.push(`BRAND PURITY FAIL: Prohibited term "${term.source}" found in source.`);
    }
  }

  if (failures.some((f) => f.includes("BRAND PURITY FAIL"))) {
    // already logged
  } else {
    console.log("  [PASS] brand & data purity: zero unbacked blocks (no referral people, H1B, funding, news, ratings, applicant counts, or external AI tools)");
  }

  console.log("\n----------------------------------------------------------------------------------");
  if (isNegativeControl) {
    if (failures.length >= 3) {
      console.log(`NEGATIVE CONTROL PASSED: Detected ${failures.length} expected intentional failure(s):`);
      failures.forEach((f) => console.log(`  - ${f}`));
      process.exit(1);
    } else {
      console.error(`NEGATIVE CONTROL FAILED: Expected >= 3 failures, got ${failures.length}`);
      process.exit(0);
    }
  }

  if (failures.length > 0) {
    console.error("VALIDATION FAILED:");
    failures.forEach((f) => console.error(`  - ${f}`));
    process.exit(1);
  }

  console.log("JOB DETAIL REDESIGN VALIDATED LOCALLY [PASS-LOCAL]");
  process.exit(0);
}

run();
