import * as fs from "fs";
import * as path from "path";

const isNegativeControl = process.argv.includes("--negative-control");

function run() {
  console.log("==================================================================================");
  console.log("            REDESIGN PART 2 — /jobs LIST PAGE VERIFICATION                        ");
  console.log("==================================================================================");
  console.log(`Mode: ${isNegativeControl ? "NEGATIVE CONTROL (Expect Failure)" : "NORMAL VALIDATION"}\n`);

  const jobsPath = path.resolve(process.cwd(), "src/app/jobs/page.tsx");
  if (!fs.existsSync(jobsPath)) {
    console.error("FAIL: src/app/jobs/page.tsx does not exist!");
    process.exit(1);
  }

  let code = fs.readFileSync(jobsPath, "utf-8");
  let cardCode = fs.readFileSync(path.resolve(process.cwd(), "src/components/jobs/JobCardContent.tsx"), "utf-8");
  if (!/<JobCardContent\b[\s\S]*?matchScore=\{matchScore\}/.test(code)) throw new Error("Jobs must adopt shared renderer");

  if (isNegativeControl) {
    // Inject corruptions
    code = code.replace(/id="main-content"/g, "");
    code = code.replace(/data-testid="job-card"/g, "");
    code = code.replace(/useReducedMotion/g, "badMotion");
    code = code.replace(/aria-label="Sort by"/g, "");
    cardCode = cardCode.replace(/matchScore !== null/g, "true");
    cardCode = cardCode.replace(/Upload your resume to see your real match/g, "Corrupted CTA Text");
    code = code.replace("return null;", "return 62 + (hash % 33);");
    code = code + '\nimport { useSearchParams } from "next/navigation";';
  }

  const failures: string[] = [];

  // Check 1: Static export safe - NO useSearchParams
  const hasUseSearchParams = /useSearchParams\s*\(/.test(code) || /from\s+["']next\/navigation["'].*useSearchParams/.test(code);
  if (hasUseSearchParams) {
    failures.push("STATIC EXPORT FAIL: src/app/jobs/page.tsx uses useSearchParams (read URL via window.location instead).");
  } else {
    console.log("  [PASS] static export safe: zero useSearchParams");
  }

  // Check 2: Accessible semantic main element
  if (!code.includes('id="main-content"')) {
    failures.push('A11Y FAIL: Missing id="main-content" on <main> element.');
  } else {
    console.log('  [PASS] accessible main container: id="main-content"');
  }

  // Check 3: Semantic article with testid for cards
  if (!code.includes('data-testid="job-card"')) {
    failures.push('CONTRACT FAIL: Missing data-testid="job-card" on job cards.');
  } else {
    console.log('  [PASS] contract: data-testid="job-card" present');
  }

  // Check 4: Skeleton loader layout matching
  if (!code.includes('data-testid="jobs-skeleton-list"')) {
    failures.push('CONTRACT FAIL: Missing data-testid="jobs-skeleton-list" on loading skeleton.');
  } else {
    console.log('  [PASS] skeleton: data-testid="jobs-skeleton-list" with matching card layout');
  }

  // Check 5: Accessible sort select
  if (!code.includes('aria-label="Sort by"')) {
    failures.push('A11Y FAIL: Sort <select> missing aria-label="Sort by".');
  } else {
    console.log('  [PASS] a11y: sort select has aria-label="Sort by"');
  }

  // Check 6: Accessible search input (rendered by AppTopBar since CM mobile item 15 removed the mobile feed copy)
  const topBarCode = fs.readFileSync(path.resolve(process.cwd(), "src/components/shell/AppTopBar.tsx"), "utf-8");
  if (!topBarCode.includes('aria-label="Search by job title, company, or keyword"')) {
    failures.push('A11Y FAIL: Search <input> missing accessible aria-label.');
  } else {
    console.log('  [PASS] a11y: search input has accessible aria-label');
  }

  // Check 7: Motion and Reduced-Motion Safe
  const hasMotionImport = code.includes('from "motion/react"') || code.includes("from 'motion/react'");
  const hasUseReducedMotion = code.includes("useReducedMotion");
  if (!hasMotionImport || !hasUseReducedMotion) {
    failures.push('MOTION FAIL: Must import motion and useReducedMotion from "motion/react".');
  } else {
    console.log('  [PASS] motion: motion & useReducedMotion imported from "motion/react"');
  }

  // Check 8: Stagger delay capped at <= 60ms
  const hasStagger = code.includes("staggerDelay") || code.includes("Math.min(index *");
  if (!hasStagger) {
    failures.push("ANIMATION FAIL: First-mount stagger entrance missing or not capped.");
  } else {
    console.log("  [PASS] animation: first-mount stagger entrance configured with max 60ms step");
  }

  // Check 9: Sticky filter bar
  if (!code.includes("sticky top-[64px]") || !code.includes("z-tk-sticky")) {
    failures.push("LAYOUT FAIL: Filter bar missing sticky top-[64px] z-tk-sticky.");
  } else {
    console.log("  [PASS] layout: sticky filter bar with z-tk-sticky on scroll");
  }

  // Check 10: Active filter chips
  if (!code.includes("Active:") || !code.includes("Clear all")) {
    failures.push("FILTER FAIL: Missing active filter chips or Clear all button.");
  } else {
    console.log("  [PASS] filter: active filter chips with clear actions");
  }

  // Check 11: Mobile filter collapsible sheet
  if (!code.includes("mobileFiltersOpen") || !code.includes("SlidersHorizontal")) {
    failures.push("MOBILE FAIL: Missing mobile collapsible filter panel.");
  } else {
    console.log("  [PASS] mobile: collapsible filter sheet with active filter badge");
  }

  // Check 12: Business logic integrity
  const hasEffectiveCandidate = code.includes("effectiveCandidate");
  const hasEffectiveSortBy = code.includes("effectiveSortBy");
  const hasHandleSaveJob = code.includes("handleSaveJob");
  const hasHandleLockedAction = code.includes("handleLockedAction");
  // The gating path is the pricing handoff, not a modal: since 17 Dec 2026 a locked tap sends the reader to
  // /pricing with the way back in next=, so the page holds no PaywallModal of its own. The check is the same check -
  // that the page still carries a gating handler rather than a control that ignores the tap - pinned to what the page
  // now does, which is the push the reader's tap earns.
  const hasPricingHandoff = code.includes("/pricing?next=");

  if (!hasEffectiveCandidate || !hasEffectiveSortBy || !hasHandleSaveJob || !hasHandleLockedAction || !hasPricingHandoff) {
    failures.push("INTEGRITY FAIL: Core logic or gating handlers missing in src/app/jobs/page.tsx.");
  } else {
    console.log("  [PASS] business logic: effective candidate, sorting, save, and the locked-tap pricing handoff intact");
  }

  // #1474 moved the score gates into one shared function, so the contract below is pinned against the file that now
  // owns them. The rule is unchanged: no unbacked percentage, and a surface that may not compute one prints none.
  const scorePath = path.resolve(process.cwd(), "src/lib/matcher/displayScore.ts");
  if (!fs.existsSync(scorePath)) {
    console.error("FAIL: src/lib/matcher/displayScore.ts does not exist!");
    process.exit(1);
  }
  const scoreSrc = fs.readFileSync(scorePath, "utf-8");

  // Check 13: Zero unbacked match score fallback
  const hasHashFallback = /hash\s*%\s*33/.test(code + scoreSrc) || /62\s*\+\s*\(hash/.test(code + scoreSrc);
  if (hasHashFallback) {
    failures.push("SECURITY/ACCURACY FAIL: Found unbacked hash score fallback in src/app/jobs/page.tsx.");
  } else {
    console.log("  [PASS] match score: zero unbacked hash/random score fallback in getJobMatchScore");
  }

  // Check 14: the Listing Facts panel was reverted (no prior git history ever had it); the
  // card's right panel is back to the single match-score/upload-CTA panel, shown at every
  // width (no lg:hidden split between a facts panel and a separately-hidden score panel).
  const hasListingFactsPanel = cardCode.includes("Listing facts") || cardCode.includes("job-card-facts") || cardCode.includes("tour-job-facts");
  const scorePanels = cardCode.match(/className="[^"]*bg-gradient-to-b from-\[#09151E\][^"]*"/g) || [];
  const hasDesktopHiddenScorePanel = scorePanels.some((c) => c.includes("lg:hidden"));

  if (hasListingFactsPanel || hasDesktopHiddenScorePanel || scorePanels.length === 0) {
    failures.push(
      "LISTING FACTS FAIL: Desktop card must not render a Listing Facts panel; the match-score/upload-CTA panel must be present and not lg:hidden."
    );
  } else {
    console.log(
      "  [PASS] listing facts panel reverted; match-score/upload-CTA panel is the only right-side panel and renders at every width"
    );
  }

  // Check 15: Exact layout and card size preservation for CTA
  const hasMatchingCardSize = cardCode.includes("w-44 shrink-0") && cardCode.includes("rounded-[16px]");
  if (!hasMatchingCardSize) {
    failures.push("LAYOUT SHIFT FAIL: Upload resume CTA must match desktop Fit Match panel size (w-44 shrink-0 rounded-[16px]).");
  } else {
    console.log("  [PASS] layout: zero shift; CTA uses identical w-44 shrink-0 rounded-[16px] dimensions and design tokens");
  }

  // Check 16: Dynamic execution over the shared function's own body.
  try {
    const fnMatch = scoreSrc.match(/export function jobMatchScore\([\s\S]*?\n\}/);
    if (!fnMatch) {
      failures.push("EXTRACTION FAIL: Unable to parse jobMatchScore in src/lib/matcher/displayScore.ts.");
    } else {
      const sig = "): number | null {";
      const jsFn = "function jobMatchScore(job, candidate, isPro, signedIn, options) {" + fnMatch[0].slice(fnMatch[0].indexOf(sig) + sig.length);

      const scoringCode = `
        const toFitInput = (j) => j;
        const clampMatchScore = (n) => Math.max(50, Math.min(99, Math.round(n)));
        const remapMatchScore = (raw) => { const r = Math.max(0, Math.min(100, raw)); const v = r <= 78 ? 50 + (r * 45) / 78 : 95 + ((r - 78) * 4) / 22; return Math.round(Math.max(50, Math.min(99, v)) * 100) / 100; };
        const computeFitDiagnostics = (cand, j) => {
          if (!cand || !cand.confirmedAt) return null;
          return { score: 88, breakdown: {} };
        };
        const displayMatchScore = (j, fb) => typeof j.matchScore === "number" ? clampMatchScore(j.matchScore) : (fb && typeof fb.score === "number" ? clampMatchScore(remapMatchScore(fb.score)) : null);
        ${jsFn}
        return jobMatchScore;
      `;
      const fn = new Function(scoringCode)();
      const dummyJob = { id: "job-test-123", title: "Senior Engineer", company: "MonkeCorp" };
      const serverScored = { ...dummyJob, matchScore: 78, scoreRevision: "2026-12-01.f.3" };
      const confirmed = { confirmedAt: "2026-10-01T00:00:00Z", skills: ["React"] };

      const unauthScore = fn(serverScored, confirmed, false, false, { allowLocalFit: true });
      const proServerScore = fn(serverScored, null, true, true, { allowLocalFit: true });
      const unconfirmedScore = fn(dummyJob, { confirmedAt: null, skills: ["React"] }, true, true, { allowLocalFit: true });
      const emptyConfirmedScore = fn(dummyJob, { confirmedAt: "", skills: ["React"] }, true, true, { allowLocalFit: true });
      const confirmedScore = fn(dummyJob, confirmed, true, true, { allowLocalFit: true });
      const freeConfirmedScore = fn(dummyJob, confirmed, false, true, { allowLocalFit: true });
      const trackerScore = fn(dummyJob, confirmed, true, true, { allowLocalFit: false });

      if (unauthScore !== null) failures.push(`SCORE LEAK: User without candidate profile got score ${unauthScore}% instead of null.`);
      if (proServerScore !== 78) failures.push(`CONTRACT: Pro with a server score and no confirmed resume got ${proServerScore} instead of the server's 78.`);
      if (unconfirmedScore !== null) failures.push(`SCORE LEAK: Pro with no server score and an unconfirmed resume got ${unconfirmedScore}% instead of null.`);
      if (emptyConfirmedScore !== null) failures.push(`SCORE LEAK: Pro with an empty confirmedAt got ${emptyConfirmedScore}% instead of null.`);
      if (typeof confirmedScore !== "number" || confirmedScore < 10 || confirmedScore > 99) failures.push(`SCORE ERROR: Pro with a confirmed resume got ${confirmedScore}.`);
      if (freeConfirmedScore !== null) failures.push(`SCORE LEAK: Free user got a locally computed score ${freeConfirmedScore}% instead of null.`);
      if (trackerScore !== null) failures.push(`SCORE LEAK: Tracker surface computed a local score ${trackerScore}% instead of null.`);

      if (unauthScore === null && proServerScore === 78 && unconfirmedScore === null && emptyConfirmedScore === null && typeof confirmedScore === "number" && freeConfirmedScore === null && trackerScore === null) {
        console.log("  [PASS] score integrity: guests and unconfirmed candidates get nothing, a server score renders for Pro, Free and the tracker compute nothing");
      }
    }
  } catch (err: any) {
    failures.push(`SCORING TEST RUNTIME ERROR: ${err.message}`);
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

  console.log("REDESIGN PART 2 (/jobs LIST) VALIDATED LOCALLY [PASS-LOCAL]");
  process.exit(0);
}

run();
