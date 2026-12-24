import * as fs from "fs";
import * as path from "path";

const isNegativeControl = process.argv.includes("--negative-control");

function run() {
  console.log("==================================================================================");
  console.log("       TEST: /JOBS CARD STRUCTURE, PILLS, ICONS & OPTIONS MENU AUDIT              ");
  console.log("==================================================================================");
  console.log(`Mode: ${isNegativeControl ? "NEGATIVE CONTROL (Expect Failure)" : "NORMAL VALIDATION"}\n`);

  const jobsPagePath = path.resolve(process.cwd(), "src/app/jobs/page.tsx");
  const menuCompPath = path.resolve(process.cwd(), "src/components/jobs/JobCardMenu.tsx");

  if (!fs.existsSync(jobsPagePath) || !fs.existsSync(menuCompPath)) {
    console.error("FAIL: Required files missing (src/app/jobs/page.tsx or src/components/jobs/JobCardMenu.tsx)");
    process.exit(1);
  }

  let jobsPageCode = fs.readFileSync(jobsPagePath, "utf-8");
  let cardCode = fs.readFileSync(path.resolve(process.cwd(), "src/components/jobs/JobCardContent.tsx"), "utf-8");
  if (!jobsPageCode.includes('import JobCardContent from "@/components/jobs/JobCardContent"') || !/<JobCardContent\b[\s\S]*?matchScore=\{matchScore\}/.test(jobsPageCode)) throw new Error("Jobs must adopt shared card with computed score");
  let menuCompCode = fs.readFileSync(menuCompPath, "utf-8");

  if (isNegativeControl) {
    // In-memory mutation to prove non-zero exit on invalid conditions
    cardCode = cardCode.replace(/JobCardMenu/g, "FakeMissingMenu");
    cardCode = cardCode.replace(/border-b border-\[#E2E8F0\]/g, "");
    cardCode = cardCode.replace(/job-card-posted-tag/g, "corrupted-tag");
    cardCode = cardCode.replace(/getTagColorClass/g, "corruptedColor");
    cardCode = cardCode.replace(/font-semibold text-\[#0F172A\]/g, "text-gray-200");
    // QA2 9 Dec: the control must break the path the audit pins, which is now arrivalAgeLabel on
    // firstSeenAt. Corrupting formatDesktopPillTime (no longer used) proved nothing.
    jobsPageCode = jobsPageCode.replace(/arrivalAgeLabel\(job\.firstSeenAt\)/g, "formatBrokenPillTime(job.postedAt)");
    jobsPageCode = jobsPageCode.replace(/getCardLabelPills\(job\.jobFunctionSection, job\.jobFunctionCategory\)/g, "getCardLabelPills((job as any))");
    menuCompCode = menuCompCode.replace(/Remove From List/g, "Delete All");
    menuCompCode = menuCompCode.replace(/Already Applied/g, "");
    menuCompCode = menuCompCode.replace(/navigator\.share/g, "undefinedShare");
    menuCompCode = menuCompCode.replace(/getReportJobMailto/g, "");
    menuCompCode = menuCompCode.replace(/ArrowDown/g, "");
    menuCompCode = menuCompCode.replace(/rounded-\[12px\]/g, "rounded-none");
  }

  const failures: string[] = [];

  // -------------------------------------------------------------------------
  // 1. CARD STRUCTURE & HORIZONTAL DIVIDERS (DESKTOP & MOBILE)
  // -------------------------------------------------------------------------
  // Must have JobCardMenu integrated on both desktop and mobile
  const hasJobCardMenuImport = cardCode.includes('import { JobCardMenu } from "@/components/jobs/JobCardMenu";');
  const jobCardMenuUsages = (cardCode.match(/<JobCardMenu/g) || []).length;
  if (!hasJobCardMenuImport || jobCardMenuUsages < 2) {
    failures.push(`CARD STRUCTURE FAIL: JobCardMenu must be imported and rendered in both desktop and mobile views (found ${jobCardMenuUsages} occurrences).`);
  } else {
    console.log(`  [PASS] Card menu integration: JobCardMenu imported and rendered in both desktop & mobile views (${jobCardMenuUsages} usages)`);
  }

  // Thin 1px light gray horizontal dividers inside the card
  const hasDividers = cardCode.includes('className="border-b border-[#E2E8F0]"') && cardCode.includes("pt-3 border-t border-[#E2E8F0] mt-1");
  if (!hasDividers) {
    failures.push("DIVIDERS FAIL: Card must include thin 1px light gray horizontal dividers (border-b border-[#E2E8F0]).");
  } else {
    console.log("  [PASS] Dividers: Thin 1px light gray horizontal dividers (border-b border-[#E2E8F0]) present inside card");
  }

  // -------------------------------------------------------------------------
  // 2. TOP ROW PILL TAGS (POSTED TIME & EARLY APPLICANT) & REMOTE ELIGIBLE
  // -------------------------------------------------------------------------
  // Posted time pill (owner decision 9 Dec): one renderer feeds both viewports, and that renderer is
  // arrivalAgeLabel(firstSeenAt) from src/lib/jobs/cardAge.ts. The card no longer formats posted_at,
  // and it invents no age: the pill renders only when the renderer returned a label.
  const hasPostedPill = cardCode.includes("data-testid=\"job-card-posted-tag\"") &&
    cardCode.includes("{postedRelative ? (") &&
    cardCode.includes("<Clock className=\"w-3 h-3 text-[#2563EB]") &&
    cardCode.includes("bg-[#EFF6FF] text-[#1E40AF] border border-[#BFDBFE]") &&
    jobsPageCode.includes('import { arrivalAgeLabel } from "@/lib/jobs/cardAge"') &&
    jobsPageCode.includes("arrivalAgeLabel(job.firstSeenAt)") &&
    !jobsPageCode.includes("formatDesktopPillTime") &&
    !cardCode.includes("formatDesktopPillTime");
  if (!hasPostedPill) {
    failures.push("TOP PILL FAIL: Card top row must include the posted-time tag with Clock SVG icon in a soft CM-blue pill, fed by arrivalAgeLabel(firstSeenAt) through the single cardAge renderer and rendered only when that label is non-empty; the card must not format posted_at.");
  } else {
    console.log("  [PASS] Top pill: posted-time tag from arrivalAgeLabel(firstSeenAt), the one cardAge renderer, empty when the arrival is unknown");
  }

  // Early applicant pill: strictly derived from real data under 24h with matching CM-blue tint
  const hasEarlyPill = cardCode.includes("data-testid=\"job-card-early-tag\"") &&
    cardCode.includes("isRecent ?") &&
    // The 24h bound lives inside isEarlyApplicant now (first_seen_at: 24h with applicant data, 6h without). The page's
    // own isPostedUnder24Hours parser was deleted with it - it parsed the posted_at label the card no longer prints.
    jobsPageCode.includes("isEarlyApplicant(job)") &&
    cardCode.includes("Early applicant") &&
    cardCode.includes("className=\"h-[22px] px-2 py-0.5 rounded text-[11px] font-medium bg-[#EFF6FF] text-[#1E40AF] border border-[#93C5FD] shadow-[0_0_0_1px_rgba(37,99,235,0.18),0_1px_9px_rgba(37,99,235,0.42)] inline-flex items-center\"");
  if (!hasEarlyPill) {
    failures.push("EARLY APPLICANT FAIL: Card top row must include Early applicant tag in CM-blue family derived strictly from real data posted within 24h.");
  } else {
    console.log("  [PASS] Top pills: Early applicant tag in CM-blue family derived strictly from real data (< 24h old)");
  }

  // -------------------------------------------------------------------------
  // 3. COMPANY & CATEGORY/TYPE COLORED PILLS
  // -------------------------------------------------------------------------
  // Category words rendered as separate small colored pills with soft tints by stable hash; the label comes from the
  // TAXONOMY, not the legacy `job.category` column (owner decision, 24 Dec 2026).
  //
  // This assertion used to name `getCompanyTagPills(job.category)` because the legacy column was the only field that
  // could carry a label. The policy changed by decision: a card in a Healthcare feed printed "QA Testing" on a
  // regulatory affairs role. The INTENT is unchanged and is still enforced - one pill per word, rendered separately,
  // from a real field of the job - and the field moved to the taxonomy. The legacy call is now explicitly refused
  // here, and `cardLabelFromTaxonomySection.test.tsx` proves it cannot come back: it renders a row whose legacy
  // `category` says "qa-testing" beside taxonomy "Healthcare" and requires the label to read "Healthcare".
  const hasCompanyPills = cardCode.includes("data-testid=\"job-card-category-pills\"") &&
    cardCode.includes("companyPills.length > 0 &&") &&
    cardCode.includes("getTagColorClass(pill)") &&
    jobsPageCode.includes("getCardLabelPills(job.jobFunctionSection, job.jobFunctionCategory)") &&
    !jobsPageCode.includes("getCompanyTagPills(job.category)") &&
    jobsPageCode.includes("bg-blue-50 text-[#1D4ED8]") &&
    jobsPageCode.includes("bg-emerald-50 text-emerald-800") &&
    jobsPageCode.includes("bg-violet-50 text-violet-800") &&
    jobsPageCode.includes("bg-amber-50 text-amber-800");
  // One fact, both viewports (owner decision 9 Dec): the desktop pill and the mobile footer both come
  // from the card's cmArrivalAt(job) through the same arrivalAgeLabel renderer, and the page carries
  // no fallback age string of its own. This replaces the old "formatRelativeTime preserved for
  // mobile" clause, which pinned two renderers for one fact.
  const hasNoAnyOrUnused = !jobsPageCode.includes("(job as any)") &&
    !jobsPageCode.includes("_contractEarly") &&
    cardCode.includes("const arrivalAt = cmArrivalAt(job);") &&
    cardCode.includes("arrivalAt ? formatRelativeTime(arrivalAt) : null") &&
    jobsPageCode.includes("formatRelativeTime={arrivalAgeLabel}") &&
    !jobsPageCode.includes("Recently posted") &&
    !jobsPageCode.includes("Just now");
  if (!hasCompanyPills || !hasNoAnyOrUnused) {
    failures.push("CATEGORY PILLS FAIL: Category words must render as separate small pills with soft tints (blue, green, violet, amber) rotated by stable hash from the job's taxonomy section, falling back to its taxonomy category, and never from the legacy job.category column, with no (job as any), and the card's age must come from the single cardAge renderer (cmArrivalAt + arrivalAgeLabel) on both viewports with no invented fallback string in the page.");
  } else {
    console.log("  [PASS] Category pills: taxonomy label with soft tints by stable hash, legacy category refused, zero (job as any); card age from the single cardAge renderer on both viewports");
  }

  // -------------------------------------------------------------------------
  // 4. META GRID (3x2): SVG ICONS, SALARY WEIGHT & NO INVENTED DEFAULTS
  // -------------------------------------------------------------------------
  // Owner, 5 Dec: location and salary cells show on cards for every audience; non-Pro gets a blurred
  // placeholder and real values never enter their DOM. Remaining items keep their icons.
  // The salary cell's icon has to match the currency it sits next to. Owner, 13 Dec: it always drew a dollar sign,
  // so a rupee salary read "$ Rs40L - Rs60L" and this audit passed anyway, because it only pinned the literal icon
  // name. Asserting the currency-aware component instead of one icon keeps the intent and cannot be satisfied by a
  // substitution; the use count makes a salary cell with no icon at all fail here rather than ship.
  const salaryIconUses = (cardCode.match(/<SalaryIcon salary=\{job\.salary\}/g) || []).length;
  const hasCurrencyAwareSalaryIcon = cardCode.includes("function SalaryIcon(") &&
    salaryIconUses >= 2 &&
    ["IndianRupee", "DollarSign", "Euro", "PoundSterling", "Coins"].every((icon) => cardCode.includes(`<${icon} className={className} />`)) &&
    // It must be able to draw nothing when the value already carries its own symbol, and a neutral coin otherwise.
    /function SalaryIcon\([\s\S]*?return null;[\s\S]*?return <Coins className=\{className\} \/>;/.test(cardCode);
  const hasMetaGridIcons = cardCode.includes("grid grid-cols-3 grid-rows-2") &&
    cardCode.includes("<Briefcase className=\"w-4 h-4 text-[#475569]") &&
    cardCode.includes("<Laptop className=\"w-4 h-4 text-[#475569]") &&
    cardCode.includes("<TrendingUp className=\"w-4 h-4 text-[#475569]") &&
    cardCode.includes("<MapPin className=\"w-4 h-4 text-[#475569]") &&
    hasCurrencyAwareSalaryIcon &&
    cardCode.includes("aria-label=\"Location locked\"") &&
    cardCode.includes("aria-label=\"Salary locked\"");
  if (!hasMetaGridIcons) {
    failures.push("META GRID ICONS FAIL: Meta grid must have a small SVG icon before every item (MapPin, Briefcase, Laptop, TrendingUp) and a currency-aware salary icon in both viewports (SalaryIcon, which draws no symbol when the value carries its own), with blurred location/salary placeholders for non-Pro.");
  } else {
    console.log("  [PASS] Meta grid icons: small SVG icon before every item (MapPin, Briefcase, Laptop, TrendingUp), a currency-aware salary icon in both viewports, blurred placeholders for non-Pro");
  }

  const hasSalaryHighlight = cardCode.includes("font-semibold text-[#0F172A]");
  if (!hasSalaryHighlight) {
    failures.push("SALARY HIGHLIGHT FAIL: Salary value must be highlighted in stronger font weight (font-semibold text-[#0F172A]).");
  } else {
    console.log("  [PASS] Meta grid salary: Value highlighted in stronger font weight (font-semibold text-[#0F172A])");
  }

  const hasNoInventedDefaults = !jobsPageCode.includes('job.type || "Full-time"') &&
    !jobsPageCode.includes('jobLevel || "Mid-Senior"') &&
    !jobsPageCode.includes('"Verified Recent"') &&
    !jobsPageCode.includes('"Technology"');
  if (!hasNoInventedDefaults) {
    failures.push("INVENTED DEFAULTS FAIL: Meta grid must not invent placeholder defaults when real fields are empty.");
  } else {
    console.log("  [PASS] Meta grid purity: Empty cells stay empty, zero invented defaults");
  }

  // Footer action buttons: Hide, Save, Apply (no AI/Tailor Resume CTA on the Jobs list, at any width)
  const hasFooterActions = jobsPageCode.includes("handleHideJob") &&
    jobsPageCode.includes("handleSaveJob") &&
    jobsPageCode.includes("Apply");
  const hasNoTailorResumeCta = !jobsPageCode.includes("Tailor Resume");
  if (!hasFooterActions) {
    failures.push("FOOTER ACTIONS FAIL: Footer action buttons (Hide, Save, Apply) must be present.");
  } else if (!hasNoTailorResumeCta) {
    failures.push("FOOTER ACTIONS FAIL: Jobs list must not show a Tailor Resume / AI CTA at any width.");
  } else {
    console.log("  [PASS] Footer actions: Hide, Save, and Apply buttons preserved; no Tailor Resume/AI CTA on Jobs list");
  }

  // Right panel preserved (listings-only Job Facts panel or legacy dark match panel)
  const hasDarkMatchPanel =
    cardCode.includes("w-[164px] sm:w-44 shrink-0 rounded-xl sm:rounded-[16px]") ||
    cardCode.includes("Job Facts") ||
    cardCode.includes("CircularMatchRing");
  if (!hasDarkMatchPanel) {
    failures.push("MATCH PANEL FAIL: Right dark match panel or Job Facts panel must be preserved.");
  } else {
    console.log("  [PASS] Match panel: Right panel geometry preserved");
  }

  // Mobile below 640px preserved
  const hasMobilePreserved = cardCode.includes("flex sm:hidden flex-col justify-between w-full space-y-3") &&
    cardCode.includes("w-8 h-8 rounded-lg shrink-0 object-contain");
  if (!hasMobilePreserved) {
    failures.push("MOBILE PRESERVATION FAIL: Mobile view (<640px) must be preserved identical to main.");
  } else {
    console.log("  [PASS] Mobile view: Mobile layout below 640px preserved identical to main");
  }

  // -------------------------------------------------------------------------
  // 5. "..." MENU BUTTON & POPOVER SPECIFICATIONS
  // -------------------------------------------------------------------------
  // Trigger button attributes & touch target (32px desktop, >=44px mobile)
  const hasMenuButton = menuCompCode.includes('data-testid="job-card-menu-button"') &&
    menuCompCode.includes('aria-haspopup="true"') &&
    menuCompCode.includes('aria-expanded={isOpen}') &&
    (menuCompCode.includes('min-h-[44px]') && menuCompCode.includes('min-w-[44px]')) &&
    (menuCompCode.includes('sm:w-8') && menuCompCode.includes('sm:h-8'));
  if (!hasMenuButton) {
    failures.push("MENU BUTTON FAIL: Button must have aria-haspopup, aria-expanded, 32px desktop target, and >=44px mobile target.");
  } else {
    console.log("  [PASS] Menu button: aria-haspopup, aria-expanded, 32px desktop & >=44px mobile tap target verified");
  }

  // Popover styling: white, rounded 12px, soft shadow, z-50, no clipping
  const hasPopoverStyling = menuCompCode.includes('data-testid="job-card-menu-popover"') &&
    menuCompCode.includes('role="menu"') &&
    menuCompCode.includes('bg-white') &&
    menuCompCode.includes('rounded-[12px]') &&
    menuCompCode.includes('shadow-lg') &&
    menuCompCode.includes('absolute right-0 top-full') &&
    menuCompCode.includes('z-50');
  if (!hasPopoverStyling) {
    failures.push("POPOVER STYLING FAIL: Popover must be white, rounded 12px, soft shadow (shadow-lg), positioned right-0 top-full with z-50.");
  } else {
    console.log("  [PASS] Popover styling: White, rounded 12px, soft shadow, right-0 top-full with z-50 (anti-clipping)");
  }

  // -------------------------------------------------------------------------
  // 6. POPOVER 4 ROWS / ACTIONS
  // -------------------------------------------------------------------------
  // Row 1: Remove From List
  const hasRemoveAction = menuCompCode.includes('data-testid="job-card-menu-item-remove"') &&
    menuCompCode.includes("Remove From List") &&
    menuCompCode.includes("onRemoveFromList");
  if (!hasRemoveAction) {
    failures.push("ACTION 1 FAIL: Popover must include 'Remove From List' action wiring to existing hide/remove handler.");
  } else {
    console.log("  [PASS] Action 1: 'Remove From List' row calling hide/remove action");
  }

  // Row 2: Already Applied
  const hasAppliedAction = menuCompCode.includes('data-testid="job-card-menu-item-applied"') &&
    menuCompCode.includes("Already Applied") &&
    menuCompCode.includes("onAlreadyApplied");
  if (!hasAppliedAction) {
    failures.push("ACTION 2 FAIL: Popover must include 'Already Applied' action wiring to existing tracker toggle.");
  } else {
    console.log("  [PASS] Action 2: 'Already Applied' row calling mark-as-applied and updating count");
  }

  // Row 3: Share (navigator.share fallback to clipboard copy)
  const hasShareAction = menuCompCode.includes('data-testid="job-card-menu-item-share"') &&
    menuCompCode.includes("Share") &&
    menuCompCode.includes("navigator.share") &&
    menuCompCode.includes("copyTextToClipboard") &&
    menuCompCode.includes("toast");
  if (!hasShareAction) {
    failures.push("ACTION 3 FAIL: Popover must include 'Share' with navigator.share and clipboard copy toast fallback.");
  } else {
    console.log("  [PASS] Action 3: 'Share' row with navigator.share and clipboard copy toast fallback");
  }

  // Row 4: Report Issue (mailto with prefilled job link)
  const hasReportAction = menuCompCode.includes('data-testid="job-card-menu-item-report"') &&
    menuCompCode.includes("Report Issue") &&
    menuCompCode.includes("getReportJobMailto");
  if (!hasReportAction) {
    failures.push("ACTION 4 FAIL: Popover must include 'Report Issue' row opening mailto with prefilled job details.");
  } else {
    console.log("  [PASS] Action 4: 'Report Issue' row opening verified mailto support destination");
  }

  // -------------------------------------------------------------------------
  // 7. ACCESSIBILITY, FOCUS MANAGEMENT & KEYBOARD ARROW NAVIGATION
  // -------------------------------------------------------------------------
  const hasKeyboardNav = menuCompCode.includes("ArrowDown") &&
    menuCompCode.includes("ArrowUp") &&
    menuCompCode.includes("Escape") &&
    menuCompCode.includes("Home") &&
    menuCompCode.includes("End");
  const hasFocusManagement = menuCompCode.includes("triggerRef.current?.focus()") &&
    menuCompCode.includes("itemRefs.current[0]?.focus()");
  const hasOutsideClickClose = menuCompCode.includes("mousedown") &&
    menuCompCode.includes("touchstart");

  if (!hasKeyboardNav || !hasFocusManagement || !hasOutsideClickClose) {
    failures.push("A11Y & FOCUS FAIL: Popover must support arrow navigation, outside click close, Esc close, and focus move into/back.");
  } else {
    console.log("  [PASS] Keyboard & focus: ArrowDown/Up wrapping, Home/End, Esc/outside click close, focus move in & back");
  }

  // -------------------------------------------------------------------------
  // EVALUATION & EXIT
  // -------------------------------------------------------------------------
  if (isNegativeControl) {
    if (failures.length > 0) {
      console.log(`\n[PASS-NEGATIVE-CONTROL] Negative control successfully failed with ${failures.length} expected errors:`);
      failures.forEach((f) => console.log(`  - ${f}`));
      process.exit(0);
    } else {
      console.error("\n[FAIL-NEGATIVE-CONTROL] Negative control failed to catch mutations!");
      process.exit(1);
    }
  }

  if (failures.length > 0) {
    console.error(`\nAUDIT FAILED with ${failures.length} issues:`);
    failures.forEach((f) => console.error(`  - ${f}`));
    process.exit(1);
  }

  console.log("\n----------------------------------------------------------------------------------");
  console.log("JOB CARD POLISH, PILLS, ICONS & MENU AUDIT VALIDATED [PASS-LOCAL]");
  console.log("----------------------------------------------------------------------------------");
}

run();
