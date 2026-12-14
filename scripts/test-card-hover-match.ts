import * as fs from "fs";
import * as path from "path";

const isNegativeControl = process.argv.includes("--negative-control");

function run() {
  console.log("==================================================================================");
  console.log("       TEST: /JOBS LIST BASE CARD PURITY & HOVER PANEL REMOVAL VALIDATION         ");
  console.log("==================================================================================");
  console.log(`Mode: ${isNegativeControl ? "NEGATIVE CONTROL (Expect Failure)" : "NORMAL VALIDATION"}\n`);

  const jobsPath = path.resolve(process.cwd(), "src/app/jobs/page.tsx");

  if (!fs.existsSync(jobsPath)) {
    console.error("FAIL: src/app/jobs/page.tsx does not exist!");
    process.exit(1);
  }

  let code = fs.readFileSync(jobsPath, "utf-8");
  let cardCode = fs.readFileSync(path.resolve(process.cwd(), "src/components/jobs/JobCardContent.tsx"), "utf-8");
  if (!code.includes('import JobCardContent from "@/components/jobs/JobCardContent"') || !/<JobCardContent\b[\s\S]*?matchScore=\{matchScore\}/.test(code)) throw new Error("Jobs must adopt shared card with computed score");

  if (isNegativeControl) {
    // Deliberate corruption: re-inject old hover panel, getDiagnosticsSummary, generic fallback, and hover hide
    code += '\n<div data-testid="card-hover-match-panel"><h3>Why this job is a match</h3></div>';
    code += '\nimport { getDiagnosticsSummary } from "@/lib/matcher/scoring";';
    code += '\n<p>Evaluated against your confirmed resume facts and requirements.</p>';
    code = code.replace(
      '<div className="min-w-0 flex-1 space-y-1.5">',
      '<div className="min-w-0 flex-1 space-y-1.5 sm:group-hover:opacity-0">'
    );
  }

  const failures: string[] = [];

  // ============================================================================
  // CHECK 1: Brand & Asset Purity
  // Zero Jobright mascot, logo, or copy
  // ============================================================================
  const lowerCode = [code, cardCode].map(s => s.toLowerCase()).join(" ");
  const hasJobright = lowerCode.includes("jobright") || lowerCode.includes("monke-agent");
  if (hasJobright) {
    failures.push("PURITY FAIL: Detected Jobright mascot/copy/brand in src/app/jobs/page.tsx");
  } else {
    console.log("  [PASS] Check 1: Zero Jobright branding, mascots, or copy detected");
  }

  // ============================================================================
  // CHECK 2: No Hover Panel or Popover of Any Kind on /jobs List Card
  // card-hover-match-panel and "Why this job is a match" MUST be absent from /jobs
  // ============================================================================
  const hasHoverPanelTestId = (code.includes('data-testid="card-hover-match-panel"') || cardCode.includes('data-testid="card-hover-match-panel"'));
  if (hasHoverPanelTestId) {
    failures.push("STRUCTURE FAIL: /jobs list card still contains data-testid='card-hover-match-panel'. Old hover panel must be removed.");
  } else {
    console.log("  [PASS] Check 2a: data-testid='card-hover-match-panel' successfully removed from /jobs");
  }

  // The contract is "no hover popover on the list card", not "this sentence may never exist". Owner, 14 Dec: the card
  // now carries a collapsed disclosure with exactly this label, so the copy is allowed inside an explicit
  // aria-expanded control (2a and 2c still forbid the hover mechanics) and still forbidden on the page itself.
  const whyMatchInPage = code.includes("Why this job is a match");
  const whyMatchInCard = cardCode.includes("Why this job is a match");
  const whyMatchIsDisclosure = /aria-expanded=\{whyOpen\}/.test(cardCode);
  if (whyMatchInPage || (whyMatchInCard && !whyMatchIsDisclosure)) {
    failures.push("HOVER LEAK: 'Why this job is a match' appears outside an explicit disclosure. The hover popover must stay removed.");
  } else {
    console.log("  [PASS] Check 2b: 'Why this job is a match' appears only behind the card's aria-expanded disclosure");
  }

  const hasHoverFadeOut = (code.includes("sm:group-hover:opacity-0") || cardCode.includes("sm:group-hover:opacity-0"));
  if (hasHoverFadeOut) {
    failures.push("LAYOUT STABILITY FAIL: Base card still crossfades out on hover (sm:group-hover:opacity-0 detected). Original card must always remain visible.");
  } else {
    console.log("  [PASS] Check 2c: Original card does not crossfade out on hover (sm:group-hover:opacity-0 absent)");
  }

  // ============================================================================
  // CHECK 3: No getDiagnosticsSummary or Generic Fallback Copy in page.tsx
  // No card may render "Evaluated against your confirmed resume facts and requirements."
  // ============================================================================
  const hasGetDiagnosticsSummary = (code.includes("getDiagnosticsSummary") || cardCode.includes("getDiagnosticsSummary"));
  if (hasGetDiagnosticsSummary) {
    failures.push("IMPORT/USAGE LEAK: src/app/jobs/page.tsx still references getDiagnosticsSummary. It must be completely removed.");
  } else {
    console.log("  [PASS] Check 3a: getDiagnosticsSummary is completely absent from src/app/jobs/page.tsx");
  }

  const hasEvaluatedAgainst = (code.includes("Evaluated against") || cardCode.includes("Evaluated against"));
  if (hasEvaluatedAgainst) {
    failures.push("COPY LEAK: src/app/jobs/page.tsx contains generic fallback 'Evaluated against'.");
  } else {
    console.log("  [PASS] Check 3b: Zero generic fallback 'Evaluated against' found in src/app/jobs/page.tsx");
  }

  // ============================================================================
  // CHECK 4: Base Card Elements Intact & Always Visible
  // Logo, badges, title, company, 2x3 metadata grid, Apply, Save
  // ============================================================================
  // The score panel is the ring and the verdict only (owner, 14 Dec); the work model lives in the fact grid and the
  // "Remote Eligible" duplicate is gone, so the grid's presence is what this checks now, not that old line.
  const hasBaseCardElements =
    cardCode.includes("<CompanyLogo") &&
    cardCode.includes("Early applicant") &&
    cardCode.includes("card-facts-desktop") &&
    cardCode.includes("grid grid-cols-3 grid-rows-2") &&
    cardCode.includes('aria-label={isSaved ? "Unlike job" : "Save job"}') &&
    cardCode.includes("<span>Apply</span>");

  if (!hasBaseCardElements) {
    failures.push("LAYOUT REGRESSION: One or more base card elements (CompanyLogo, badges, fact grid, Save, Apply) missing from page.tsx.");
  } else {
    console.log("  [PASS] Check 4: Card (logo, badges, fact grids, Save, Apply) verified intact and always shown");
  }

  // ============================================================================
  // EVALUATION & VERDICT
  // ============================================================================
  console.log("\n----------------------------------------------------------------------------------");
  if (isNegativeControl) {
    if (failures.length > 0) {
      console.log("NEGATIVE CONTROL PASSED: Test caught deliberate corruption as expected.");
      console.log(`Caught issues:\n - ${failures.join("\n - ")}`);
      process.exit(0);
    } else {
      console.error("NEGATIVE CONTROL FAILED: Test failed to detect deliberate corruption!");
      process.exit(1);
    }
  } else {
    if (failures.length > 0) {
      console.error("VALIDATION FAILED with errors:\n - " + failures.join("\n - "));
      process.exit(1);
    } else {
      console.log("JOB CARD HOVER REMOVAL & BASE CARD VALIDATION [PASS-LOCAL]");
      process.exit(0);
    }
  }
}

run();
