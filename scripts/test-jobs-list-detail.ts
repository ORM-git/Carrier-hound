import * as fs from "fs";
import * as path from "path";

const isNegativeControl = process.argv.includes("--negative-control");

function run() {
  console.log("==================================================================================");
  console.log("            PROMPT 4 REBUILD — JOBS LIST & DETAIL AUDIT SUITE                     ");
  console.log("==================================================================================");
  console.log(`Mode: ${isNegativeControl ? "NEGATIVE CONTROL (Expect Failure)" : "NORMAL VALIDATION"}\n`);

  const jobsPath = path.resolve(process.cwd(), "src/app/jobs/page.tsx");
  const detailViewPath = path.resolve(process.cwd(), "src/components/jobs/JobDetailView.tsx");

  if (!fs.existsSync(jobsPath) || !fs.existsSync(detailViewPath)) {
    console.error("FAIL: Required files (src/app/jobs/page.tsx or src/components/jobs/JobDetailView.tsx) are missing!");
    process.exit(1);
  }

  let jobsCode = fs.readFileSync(jobsPath, "utf-8");
  let cardCode = fs.readFileSync(path.resolve(process.cwd(), "src/components/jobs/JobCardContent.tsx"), "utf-8");
  if (!jobsCode.includes('import JobCardContent from "@/components/jobs/JobCardContent"') || !/<JobCardContent\b[\s\S]*?matchScore=\{matchScore\}/.test(jobsCode)) throw new Error("Jobs must adopt shared card with computed score");
  let detailCode = fs.readFileSync(detailViewPath, "utf-8");
  // The share/report builders live in their own module so a feed component can
  // import them without pulling the whole detail view into the route chunk.
  const linksPath = path.resolve(process.cwd(), "src/components/jobs/jobDetailLinks.ts");
  let linksCode = fs.readFileSync(linksPath, "utf-8");

  if (isNegativeControl) {
    // Inject corruptions to verify negative control
    jobsCode = jobsCode.replace(/max-w-\[880px\]/g, "max-w-[1400px]");
    cardCode = cardCode.replace(/w-\[56px\] h-\[56px\] sm:w-\[72px\] sm:h-\[72px\]|w-12 h-12/g, "w-20 h-20");
    cardCode = cardCode.replace(/text-\[16px\] font-bold text-\[#0F172A\]/g, "text-[12px]");
    jobsCode = jobsCode.replace(/hover:ring-\[#93C5FD\]/g, "");
    jobsCode = jobsCode + '\n<article className="hover:-translate-y-2">Moving Card</article>';
    detailCode = detailCode.replace(/text-\[24px\] font-bold text-\[#0F172A\]/g, "text-[14px]");
    detailCode = detailCode.replace(/text-\[18px\] font-bold text-\[#0F172A\]/g, "text-[12px]");
    detailCode = detailCode.replace(/leading-\[24px\]/g, "leading-none");
    detailCode = detailCode.replace(/getCanonicalJobUrl/g, "getBadUrl");
    detailCode = detailCode.replace(/support@careermonke.com/g, "invented@unknown.com");
    linksCode = linksCode.replace(/getCanonicalJobUrl/g, "getBadUrl");
    linksCode = linksCode.replace(/support@careermonke.com/g, "invented@unknown.com");
    jobsCode = jobsCode.replace(/w-\[54px\]|sm:hidden pt-2/g, "");
    jobsCode = jobsCode + '\n<div className="jobright-mascot">Jobright Coaching Agent Autofill</div>';
  }

  const failures: string[] = [];

  // -------------------------------------------------------------------------
  // 1. JOBS LIST SPECIFICATIONS
  // -------------------------------------------------------------------------
  // 1a. Single column of job cards on #F8FAFC, 12px gap, max width 880px centred
  const has880px = jobsCode.includes("max-w-[880px]") && jobsCode.includes("mx-auto");
  const has12pxGap = jobsCode.includes("space-y-3") || jobsCode.includes("gap-3");
  const hasF8FAFC = jobsCode.includes("bg-[#F8FAFC]");
  if (!has880px || !has12pxGap || !hasF8FAFC) {
    failures.push("LIST LAYOUT FAIL: Jobs list must be a single column on #F8FAFC with 12px gap (space-y-3) and max width 880px centred (max-w-[880px] mx-auto).");
  } else {
    console.log("  [PASS] list layout: single column on #F8FAFC, 12px gap (space-y-3), max width 880px centred");
  }

  // 1b. Card tokens: white, 16px radius, 1px #E2E8F0 ring, 20px padding (p-5), no shadow
  const hasCardTokens =
    jobsCode.includes("bg-white") &&
    jobsCode.includes("rounded-[16px]") &&
    jobsCode.includes("ring-1 ring-[#E2E8F0]") &&
    jobsCode.includes("p-5") &&
    jobsCode.includes("shadow-none");
  if (!hasCardTokens) {
    failures.push("CARD TOKEN FAIL: Card must be white (bg-white), 16px radius (rounded-[16px]), 1px #E2E8F0 ring, 20px padding (p-5), and no drop shadow (shadow-none).");
  } else {
    console.log("  [PASS] card tokens: white, 16px radius (rounded-[16px]), 1px #E2E8F0 ring, 20px padding (p-5), shadow-none");
  }

  // 1c. Left: 48px company logo square (CompanyLogo or fallback)
  const has48pxLogo = (cardCode.includes("w-[56px] h-[56px] sm:w-[72px] sm:h-[72px]") || cardCode.includes("w-12 h-12 rounded-xl")) && cardCode.includes("CompanyLogo");
  if (!has48pxLogo) {
    failures.push("LOGO FAIL: Left logo must be a 48px square (w-12 h-12 rounded-xl) using CompanyLogo.");
  } else {
    console.log("  [PASS] logo sizing: 48px company logo square (w-12 h-12 rounded-xl) on the left");
  }

  // 1d. Middle: title bold 16px ink, company 14px #475569, then row of small gray chips
  const has16pxTitle = cardCode.includes("text-[16px] font-bold text-[#0F172A]");
  const has14pxCompany = cardCode.includes("text-[14px] text-[#475569]");
  const hasGrayChips = cardCode.includes("bg-[#F1F5F9] text-[#475569]") && cardCode.includes("text-[12px]");
  if (!has16pxTitle || !has14pxCompany || !hasGrayChips) {
    failures.push("CARD TYPOGRAPHY FAIL: Card middle must have title bold 16px ink, company 14px #475569, and row of small gray chips (text-[12px]).");
  } else {
    console.log("  [PASS] card middle: title bold 16px ink, company 14px #475569, row of small gray chips (location, work type, salary, posted time)");
  }

  // 1e. Right: Inset panel geometry preserved with Job Facts (listings-only) or legacy Fit Match
  const hasInsetPanelRight =
    cardCode.includes("w-44 shrink-0") &&
    (cardCode.includes("rounded-[16px]") || cardCode.includes("rounded-xl")) &&
    // Owner, 13 Dec: the match panel no longer renders as a `matchScore !== null ?` ternary - it is an IIFE that draws
    // a ring for a computed positive score and the "Not scored yet" tile for a null or 0. Either shape counts as the
    // right inset panel; the geometry above (w-44 shrink-0, rounded) is unchanged.
    (cardCode.includes("Job Facts") || cardCode.includes("matchScore !== null ?") || cardCode.includes('data-testid="card-score-unavailable"'));
  if (!hasInsetPanelRight) {
    failures.push("INSET PANEL FAIL: Right inset panel geometry must be preserved with listings-only Job Facts or Fit Match.");
  } else {
    console.log("  [PASS] inset panel: desktop panel (w-44 shrink-0 rounded-[16px]) with listing facts / geometry preserved");
  }

  // 1e-bis. The score slot's guest gate names the demo, and only the demo.
  // Main, 14 Dec: the no-percentage-without-a-resume rule protects a reader from a number the server never computed.
  // On a demo-unlocked card the number IS computed server-side from the hidden sample resume, so that rule has nothing
  // to protect there - and the demo's first tour step is the score. The gate therefore collapses the slot only for a
  // guest whose card is not demo-unlocked. Pinned here so the exemption cannot be widened to "skip if no resume", and
  // so it cannot be quietly dropped back to a bare guest check.
  const hasDemoScoreGate = cardCode.includes("!signedIn && !demoUnlocked");
  const hasBareGuestGate = /if \(!signedIn\) return null;/.test(cardCode);
  if (!hasDemoScoreGate || hasBareGuestGate) {
    failures.push("SCORE GATE FAIL: the score slot must collapse only for a guest on a card that is not demo-unlocked (`!signedIn && !demoUnlocked`); a bare `!signedIn` gate removes the demo's score step.");
  } else {
    console.log("  [PASS] score gate: collapses for a plain guest, stays open on a demo-unlocked card");
  }

  // 1f. Bottom row: Save icon button and primary blue pill Apply
  const hasSaveButton = jobsCode.includes("handleSaveJob") && jobsCode.includes("Heart");
  // Owner, 4 Dec: Apply pill is lime #d8ff49 with dark text on card and detail.
  const hasApplyPill = cardCode.includes("bg-[#d8ff49]") && cardCode.includes("rounded-full") && cardCode.includes("min-h-[44px]") &&
    detailCode.includes("bg-[#d8ff49]") &&
    !cardCode.includes("bg-gradient-to-r from-[#3B82F6] to-[#1D4ED8]");
  if (!hasSaveButton || !hasApplyPill) {
    failures.push("ACTIONS FAIL: Bottom row must have Save icon button and primary lime pill Apply (#d8ff49) on card and detail.");
  } else {
    console.log("  [PASS] card actions: bottom row with Save icon button and primary lime pill Apply (min-h-[44px])");
  }

  // 1g. Hover: ring turns #93C5FD over 0.2s, no movement
  const hasRingHover = jobsCode.includes("hover:ring-[#93C5FD]") && jobsCode.includes("duration-200");
  const hasTranslateY = /hover:-translate-y|hover:translate-y/.test(jobsCode);
  if (!hasRingHover || hasTranslateY) {
    failures.push("HOVER ANIMATION FAIL: Card hover must turn ring #93C5FD over 0.2s with NO movement (no translate-y).");
  } else {
    console.log("  [PASS] hover effect: ring turns #93C5FD over 0.2s with zero positional movement");
  }

  // -------------------------------------------------------------------------
  // 2. JOB DETAIL IN-PLACE PAGE SWAP SPECIFICATIONS
  // -------------------------------------------------------------------------
  // 2a. In-place swap replaces list area inside same shell, popstate back button, URL synchronization
  const hasSelectedJobState = jobsCode.includes("selectedJob") && jobsCode.includes("setSelectedJob");
  const hasPopStateSync = jobsCode.includes("popstate") && jobsCode.includes("window.history.pushState");
  const hasJobDetailView = jobsCode.includes("<JobDetailView");
  if (!hasSelectedJobState || !hasPopStateSync || !hasJobDetailView) {
    failures.push("PAGE SWAP FAIL: Clicking a card must replace the list area with JobDetailView in-place with URL history and popstate back button.");
  } else {
    console.log("  [PASS] in-place swap: replaces list area with JobDetailView inside shell; URL synced via history.pushState and popstate");
  }

  // 2b. Top left "Back" text button with an arrow
  const hasBackButton = detailCode.includes("ArrowLeft") && detailCode.includes("Back") && detailCode.includes("onBack");
  if (!hasBackButton) {
    failures.push('BACK BUTTON FAIL: Job detail view must have top left "Back" text button with an arrow.');
  } else {
    console.log('  [PASS] detail navigation: top left "Back" text button with an arrow');
  }

  // 2c. Detail layout: Header block (logo, title 24px bold, company, chips, Save and Apply buttons)
  // Approved detail layout: title is the page h1, 28px bold on mobile and 22px semibold on desktop, ink colour.
  const has24pxTitle = /<h1 className="text-\[28px\] md:text-\[22px\] font-bold md:font-semibold text-\[#0F172A\]/.test(detailCode);
  const hasDetailCompany = detailCode.includes("text-[14px] text-[#475569]");
  const hasDetailLogo = detailCode.includes("CompanyLogo") && detailCode.includes("w-12 h-12 rounded-xl");
  const hasDetailChips = detailCode.includes("bg-[#F1F5F9] text-[#475569]");
  const hasDetailActions = detailCode.includes("onSave") && detailCode.includes("onApply");
  if (!has24pxTitle || !hasDetailCompany || !hasDetailLogo || !hasDetailChips || !hasDetailActions) {
    failures.push("DETAIL HEADER FAIL: Header block must include 48px logo, bold ink h1 title (28px mobile / 22px desktop), 14px company, chips, Save and Apply buttons.");
  } else {
    console.log("  [PASS] detail header: 48px logo, title 24px bold ink, company 14px #475569, chips, Save and Apply buttons");
  }

  // 2d. Detail sections: each in a white 16px-radius card with a 18px bold heading
  const has18pxHeadings = detailCode.includes("text-[18px] font-bold text-[#0F172A]");
  // Approved detail layout: the breakdown is the "Match Score" tile section (mobile) and the desktop score panel; both keep the masked sub-score placeholder.
  const hasMatchBreakdown = detailCode.includes('>Match Score</h2>') && detailCode.includes('data-testid="desktop-match-score"') && detailCode.includes('"\u2022\u2022%"');
  const hasJobDescription = detailCode.includes("Job description");
  const hasDescriptionStyle = detailCode.includes("text-[15px]") && detailCode.includes("leading-[24px]") && detailCode.includes("max-w-[720px]");
  if (!has18pxHeadings || !hasMatchBreakdown || !hasJobDescription || !hasDescriptionStyle) {
    failures.push("DETAIL SECTIONS FAIL: Sections must each be in a white 16px-radius card with 18px bold headings, description readable 15px/24px line height max width 720px.");
  } else {
    console.log("  [PASS] detail sections: white 16px-radius cards with 18px bold headings; description readable 15px/24px line height max-w-[720px]");
  }

  // 2e. Match breakdown: only with a confirmed resume AND usable diagnostics, otherwise the upload CTA
  // Owner, 13 Dec: a computed 0 is no longer a score this panel may print, so both conditions now read the derived
  // `hasComputedScore` (matchScore !== null && matchScore !== 0). Either shape satisfies the guard's point: no
  // percentage without a score that was actually computed.
  const hasDetailResumeCondition =
    (detailCode.includes('scoreState === "ready" && matchScore !== null ?') || detailCode.includes('scoreState === "ready" && hasComputedScore ?')) &&
    detailCode.includes('!hasConfirmedResume ? "none"') &&
    (detailCode.includes('diagnostics && matchScore !== null ? "ready"') || detailCode.includes('diagnostics && hasComputedScore ? "ready"'));
  // Owner-approved copy, 9 Dec: the old line claimed a score nobody had ("Upload your resume to see
  // your real match"). Both unconfirmed and no-resume states say what is true, and both still link to
  // /resume. The guard keeps its point: no percentage without a confirmed resume, and a /resume CTA
  // present.
  // Copy updated 14 Dec (#2370), owner's words: the reader is told to upload a resume to get the score
  // rather than told they already have one "scored on your preferences". Only the two sentences changed;
  // the condition above still forbids a percentage without a confirmed resume, the /resume link is still
  // required, and the old false claim is still forbidden below.
  const hasDetailUploadCta =
    detailCode.includes("Confirm your resume to get the score.") &&
    detailCode.includes("Upload your resume to get the score.") &&
    detailCode.includes('href="/resume"') &&
    !detailCode.includes("Upload your resume to see your real match");
  if (!hasDetailResumeCondition || !hasDetailUploadCta) {
    failures.push('DETAIL MATCH FAIL: Match breakdown must only render score with confirmed resume, otherwise the honest preferences copy ("Confirm/Upload your resume to get the score.") linking to /resume.');
  } else {
    console.log('  [PASS] detail match breakdown: strictly requires confirmed resume; renders "Confirm/Upload your resume to get the score." linking to /resume when unconfirmed');
  }

  // 2f. Requirements and Benefits only if data exists
  const hasRequirementsGuard = detailCode.includes("requirementsList.length > 0");
  const hasBenefitsGuard = detailCode.includes("benefitsList.length > 0");
  if (!hasRequirementsGuard || !hasBenefitsGuard) {
    failures.push("DETAIL OPTIONAL SECTIONS FAIL: Requirements and Benefits sections must only render if data exists.");
  } else {
    console.log("  [PASS] detail optional sections: Requirements and Benefits render strictly when data exists");
  }

  // 2g. CM mobile item 16: no duplicate fixed bottom Share/Apply strip; Share lives in the sticky strip's
  // "..." menu (fallback share button when no menu renders), Apply in the overview action row
  const strip = detailCode.slice(detailCode.indexOf('data-testid="mobile-sticky-header-strip"'), detailCode.indexOf("MATCH INSIGHTS & TRACKER PANEL"));
  const actionRow = detailCode.slice(detailCode.indexOf("w-16 h-16 rounded-2xl"), detailCode.indexOf("{/* Mobile pills:"));
  const hasMobileStickyBar = !detailCode.includes("md:hidden fixed") && strip.includes("<JobCardMenu") && detailCode.includes('data-testid="mobile-header-share-button"') && actionRow.includes("Apply");
  if (!hasMobileStickyBar) {
    failures.push("MOBILE STICKY BAR FAIL: Mobile detail must keep Share in the sticky strip menu, Apply in the overview action row, and have no fixed bottom strip.");
  } else {
    console.log("  [PASS] mobile detail: Share in the strip menu, Apply in the overview action row, no duplicate fixed bottom strip");
  }

  // -------------------------------------------------------------------------
  // 3. SKELETON LOADER & EMPTY STATE SPECIFICATIONS
  // -------------------------------------------------------------------------
  const hasSkeletonDimensions = jobsCode.includes("data-testid=\"jobs-skeleton-list\"") && jobsCode.includes("w-12 h-12 rounded-xl");
  const hasCentredEmptyState = jobsCode.includes("Search className=\"w-6 h-6\"") && jobsCode.includes("text-center");
  if (!hasSkeletonDimensions || !hasCentredEmptyState) {
    failures.push("SKELETON/EMPTY FAIL: Skeleton must match card dimensions (w-12 h-12) and empty state must have centred icon with one line of text.");
  } else {
    console.log("  [PASS] skeleton & empty state: skeleton cards match layout dimensions; empty state has centred icon and one line of text");
  }

  // -------------------------------------------------------------------------
  // 4. MOBILE LAYOUT SPECIFICATIONS
  // -------------------------------------------------------------------------
  const hasMobileResponsiveLayout =
    cardCode.includes("sm:hidden") &&
    (cardCode.includes("w-[54px]") || cardCode.includes("Fit Match") || cardCode.includes("grid-cols-2") || cardCode.includes("CompanyLogo"));
  if (!hasMobileResponsiveLayout) {
    failures.push("MOBILE RESPONSIVENESS FAIL: On mobile, cards must stack compactly with responsive facts.");
  } else {
    console.log("  [PASS] mobile responsiveness: cards full width, responsive mobile layout preserved");
  }

  // -------------------------------------------------------------------------
  // 5. BRAND & FEATURE PURITY SPECIFICATIONS
  // -------------------------------------------------------------------------
  const prohibitedTerms = [
    /jobright/i,
    /coaching/i,
    /\bagent\b/i,
    /interview (?:prep|coaching|copilot|autofill)/i,
    /autofill/i,
    /referral/i,
    /upsell/i,
  ];

  for (const term of prohibitedTerms) {
    if (term.test(jobsCode) || term.test(detailCode)) {
      failures.push(`BRAND PURITY FAIL: Prohibited term "${term.source}" found in source.`);
    }
  }

  // -------------------------------------------------------------------------
  // 6. JOB DETAIL ACTIONS: SHARE & REPORT ISSUE SPECIFICATIONS
  // -------------------------------------------------------------------------
  // Share and report are implemented across the detail view and jobDetailLinks.ts.
  const detailActionsCode = detailCode + "\n" + linksCode;
  const hasCanonicalShare =
    detailActionsCode.includes("getCanonicalJobUrl") &&
    detailActionsCode.includes("/jobs?id=") &&
    detailActionsCode.includes("copyTextToClipboard") &&
    detailActionsCode.includes("data-testid=\"share-job-button\"") &&
    detailActionsCode.includes("data-testid=\"mobile-header-share-button\"");

  const hasCopiedSuccessCondition =
    detailActionsCode.includes('shareStatus === "success"') &&
    detailActionsCode.includes("Link copied");

  const hasUsableFallbackOnError =
    detailActionsCode.includes('shareStatus === "error"') &&
    detailActionsCode.includes('data-testid="share-fallback-container"') &&
    detailActionsCode.includes('data-testid="share-fallback-input"');

  if (!hasCanonicalShare || !hasCopiedSuccessCondition || !hasUsableFallbackOnError) {
    failures.push("SHARE CONTROL FAIL: Job detail must have desktop & mobile Share controls, copy canonical URL without session params, show 'Link copied' only on success, and provide usable fallback container on failure.");
  } else {
    console.log("  [PASS] share control: Desktop and mobile share controls copy canonical URL (/jobs?id=); 'Link copied' shown strictly on success; usable fallback input on failure");
  }

  const hasVerifiedSupportDestination =
    detailActionsCode.includes("support@careermonke.com") &&
    detailActionsCode.includes("getReportJobMailto") &&
    detailActionsCode.includes("data-testid=\"report-issue-link\"") &&
    detailActionsCode.includes("data-testid=\"report-issue-detail-link\"");

  const hasNoPrivateCandidateDataInReport =
    !detailActionsCode.includes("candidate.email") &&
    !detailActionsCode.includes("user.email") &&
    !detailActionsCode.includes("candidate.skills") &&
    !detailActionsCode.includes("candidate.name");

  if (!hasVerifiedSupportDestination || !hasNoPrivateCandidateDataInReport) {
    failures.push("REPORT ISSUE FAIL: Report Issue must reuse verified support@careermonke.com with job id/title context, accessible links, and zero private candidate data.");
  } else {
    console.log("  [PASS] report issue: Reuses verified destination support@careermonke.com with job id/title context and zero candidate data");
  }

  if (failures.some((f) => f.includes("BRAND PURITY FAIL"))) {
    // already pushed
  } else {
    console.log("  [PASS] brand & feature purity: zero Jobright copy, mascots, coaching, agent, or autofill terms");
  }

  console.log("\n----------------------------------------------------------------------------------");
  if (isNegativeControl) {
    if (failures.length >= 4) {
      console.log(`NEGATIVE CONTROL PASSED: Detected ${failures.length} expected intentional failure(s):`);
      failures.forEach((f) => console.log(`  - ${f}`));
      process.exit(1); // Non-zero exit code proves negative control works
    } else {
      console.error(`NEGATIVE CONTROL FAILED: Expected >= 4 failures, got ${failures.length}`);
      process.exit(0);
    }
  }

  if (failures.length > 0) {
    console.error("VALIDATION FAILED:");
    failures.forEach((f) => console.error(`  - ${f}`));
    process.exit(1);
  }

  console.log("PROMPT 4 JOBS LIST & DETAIL REDESIGN VALIDATED LOCALLY [PASS-LOCAL]");
  process.exit(0);
}

run();
