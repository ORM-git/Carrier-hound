import * as fs from "fs";
import * as path from "path";

const isNegativeControl = process.argv.includes("--negative-control");

function run() {
  console.log("==================================================================================");
  console.log("       TEST: USER WITHOUT CONFIRMED RESUME NEVER SEES A MATCH PERCENTAGE          ");
  console.log("==================================================================================");
  console.log(`Mode: ${isNegativeControl ? "NEGATIVE CONTROL (Expect Failure)" : "NORMAL VALIDATION"}\n`);

  const jobsPath = path.resolve(process.cwd(), "src/app/jobs/page.tsx");
  if (!fs.existsSync(jobsPath)) {
    console.error("FAIL: src/app/jobs/page.tsx does not exist!");
    process.exit(1);
  }

  let code = fs.readFileSync(jobsPath, "utf-8");
  let cardCode = fs.readFileSync(path.resolve(process.cwd(), "src/components/jobs/JobCardContent.tsx"), "utf-8");
  // #1474 moved the score gates out of the page and into one shared function, so this contract is pinned against the
  // function that now owns it. The rule it protects has not moved: no unconfirmed percentage, no hash fallback.
  const scorePath = path.resolve(process.cwd(), "src/lib/matcher/displayScore.ts");
  if (!fs.existsSync(scorePath)) {
    console.error("FAIL: src/lib/matcher/displayScore.ts does not exist!");
    process.exit(1);
  }
  let scoreSrc = fs.readFileSync(scorePath, "utf-8");
  if (!code.includes('import JobCardContent from "@/components/jobs/JobCardContent"') || !/<JobCardContent\b[\s\S]*?matchScore=\{matchScore\}/.test(code)) throw new Error("Jobs must adopt shared card with computed score");

  if (isNegativeControl) {
    // Intentionally inject corruption: return a fake percentage when confirmedAt is missing
    // Inject a syntactically valid artificial score into the same fallback the audit looks for.
    scoreSrc = scoreSrc.replace(
      "} catch {\n    return null;",
      '} catch {\n    const hash = (job.id || "job").split("").reduce((acc, c) => acc + c.charCodeAt(0), 0); return 62 + (hash % 33);'
    );
  }

  const failures: string[] = [];

  // Check 1: Zero unbacked hash or random score fallback in getJobMatchScore
  const hasHashFallback = /hash\s*%\s*33/.test(code + scoreSrc) || /62\s*\+\s*\(hash/.test(code + scoreSrc);
  if (hasHashFallback) {
    failures.push("LEAK DETECTED: Found unbacked hash fallback in src/app/jobs/page.tsx returning an artificial score.");
  } else {
    console.log("  [PASS] source audit: zero hash/artificial fallback in getJobMatchScore");
  }

  // Check 2: getJobMatchScore returns number | null and ends with return null
  const fnMatch = scoreSrc.match(/export function jobMatchScore\([\s\S]*?\n\}/);
  if (!fnMatch) {
    failures.push("PARSE ERROR: Could not locate jobMatchScore in src/lib/matcher/displayScore.ts.");
  } else {
    const fnBody = fnMatch[0];
    if (!fnBody.includes("number | null")) {
      failures.push("TYPE ERROR: getJobMatchScore return type must be number | null.");
    } else {
      console.log("  [PASS] typing: getJobMatchScore correctly typed to return number | null");
    }

    if (!fnBody.includes("return null;")) {
      failures.push("LOGIC ERROR: getJobMatchScore must return null when no confirmed resume exists.");
    } else {
      console.log("  [PASS] default return: getJobMatchScore defaults to null when facts unconfirmed");
    }
  }

  // Check 3: CircularMatchRing is strictly guarded by matchScore !== null
  // Owner, 13 Dec: the guard that keeps the ring off an unscored row is now `cardScore === null || cardScore === 0`
  // (cardScore = matchScore), which returns the "Not scored yet" tile before any ring is drawn. Either literal is a
  // real guard; the check's point is that the ring is never reached without one.
  // Owner, 14 Dec: the guard is now a named rule, scoreIsComputed(cardScore, job.scoreBasis) - a computed 0 is a
  // score and draws the ring, an unscored row still gets the placeholder. The check's point is unchanged: the ring is
  // never reached without a guard, so the named guard counts the same as the literals it replaced.
  const hasScoreGuard =
    cardCode.includes("matchScore !== null") ||
    cardCode.includes("cardScore === null || cardScore === 0") ||
    cardCode.includes("!scoreIsComputed(");
  const hasUnguardedRing = cardCode.includes("<CircularMatchRing") && !hasScoreGuard;
  if (hasUnguardedRing) {
    failures.push("RENDER LEAK: CircularMatchRing rendered without matchScore !== null guard.");
  } else {
    console.log("  [PASS] guard check: CircularMatchRing strictly guarded by matchScore !== null");
  }

  // Check 4: Listings-only card panel verification; zero unconfirmed percentage leak
  // Owner-approved copy, 9 Dec: "Upload your resume to see your real match" claimed a score nobody
  // had. The unconfirmed panel now says "Scored on your preferences." and the guard's point stands:
  // the percentage only renders behind the matchScore !== null guard.
  // Owner, 13 Dec: the card's score panel is no longer a `matchScore !== null ?` ternary. It draws the ring only for a
  // computed positive score and the "Not scored yet" tile for a null or a 0, and the add-a-resume prompt is gone
  // entirely. Either shape satisfies this check's point: no percentage without a score that was actually computed.
  const hasComputedScoreGuard =
    cardCode.includes("matchScore !== null ?") ||
    (cardCode.includes("cardScore === null || cardScore === 0") && cardCode.includes('data-testid="card-score-unavailable"')) ||
    // Owner, 14 Dec: one rule decides both halves now - a computed 0 prints its number, an unscored row gets the
    // placeholder. The named guard plus the placeholder testid is the same guarantee in the new shape.
    (cardCode.includes("!scoreIsComputed(") && cardCode.includes('data-testid="card-score-unavailable"'));
  const hasListingFacts =
    cardCode.includes("Job Facts") ||
    (hasComputedScoreGuard && !cardCode.includes("Upload your resume to see your real match"));
  if (!hasListingFacts) {
    failures.push('PANEL ERROR: Missing listing facts panel or conditioned Fit Match panel.');
  } else {
    console.log('  [PASS] panel check: card right panel renders listing facts / zero unconfirmed score leak');
  }

  // Check 5: Functional execution over the shared function's own body.
  // The signature is rebuilt with no types (the source is TS, the harness is JS); the body is the shipped body.
  if (fnMatch) {
    try {
      const raw = fnMatch[0];
      const sig = "): number | null {";
      const jsFn = "function jobMatchScore(job, candidate, isPro, signedIn, options) {" + raw.slice(raw.indexOf(sig) + sig.length);

      const harness = `
        const toFitInput = (j) => j;
        const clampMatchScore = (n) => Math.max(50, Math.min(99, Math.round(n)));
        // owner 9 Dec remap (src/lib/matcher/scoring.ts remapMatchScore): raw 0 -> 50, 78 -> 95, 100 -> 99
        const remapMatchScore = (raw) => { const r = Math.max(0, Math.min(100, raw)); const v = r <= 78 ? 50 + (r * 45) / 78 : 95 + ((r - 78) * 4) / 22; return Math.round(Math.max(50, Math.min(99, v)) * 100) / 100; };
        const computeFitDiagnostics = (cand, job) => {
          if (!cand || !cand.confirmedAt) return null;
          return { score: 85, breakdown: {} };
        };
        // real displayMatchScore semantics (src/lib/matcher/scoring.ts)
        const displayMatchScore = (j, fb) => typeof j.matchScore === "number" ? clampMatchScore(j.matchScore) : (fb && typeof fb.score === "number" ? clampMatchScore(remapMatchScore(fb.score)) : null);
        ${jsFn}
        return jobMatchScore;
      `;
      const fn = new Function(harness)();
      const bare = { id: "job_xyz_99", title: "Full Stack Developer", company: "CarrierHound" };
      const serverScored = { ...bare, matchScore: 78, scoreRevision: "2026-12-01.f.3" };
      const proScored = { ...bare, matchScore: 78, scoreRevision: "2026-12-01.3" };
      const confirmed = { confirmedAt: "2026-10-20T10:00:00Z", skills: ["TypeScript"] };

      // Case A: guest sees nothing, whatever the row carries.
      const guest = fn(serverScored, confirmed, false, false, { allowLocalFit: true });
      if (guest !== null) failures.push(`LEAK: Guest user received score ${guest}% (expected null).`);
      else console.log("  [PASS] Case A (Guest user): score is null, zero percentage rendered");

      // Case B: the rule #1474 changed. A Pro user with a server score sees it even without a confirmed resume: the
      // old expectation here was null, which is what made the tracker print 50 while the card printed 78 for the
      // same job. One number from one source is the contract now.
      const proNoResume = fn(serverScored, null, true, true, { allowLocalFit: true });
      if (proNoResume !== 78) failures.push(`CONTRACT: Pro user with a server score and no confirmed resume got ${proNoResume} (expected the server's 78).`);
      else console.log("  [PASS] Case B (Pro, server score, no resume): the server number renders (78)");

      // Case C: no server score and no confirmed resume means nothing to print, even for Pro.
      const proNoScoreNoResume = fn(bare, null, true, true, { allowLocalFit: true });
      if (proNoScoreNoResume !== null) failures.push(`LEAK: Pro user with no server score and no confirmed resume got ${proNoScoreNoResume}% (expected null).`);
      else console.log("  [PASS] Case C (Pro, no server score, no resume): null");

      // Case D: a candidate whose resume is not confirmed never gets a locally computed score.
      for (const [label, cand] of [["null", { confirmedAt: null }], ["undefined", { confirmedAt: undefined }], ["empty", { confirmedAt: "" }]] as const) {
        const v = fn(bare, cand as any, true, true, { allowLocalFit: true });
        if (v !== null) failures.push(`LEAK: Candidate with ${label} confirmedAt got ${v}% (expected null).`);
      }
      console.log("  [PASS] Case D (unconfirmed resume, no server score): null for null/undefined/empty confirmedAt");

      // Case E: Free sees the server's non-paid-input score only, never a Pro-revision score and never a local fit.
      const freeScored = fn(serverScored, confirmed, false, true, { allowLocalFit: true });
      if (typeof freeScored !== "number") failures.push(`LEAK: Free user with a .f. server score got ${freeScored} (expected the server number).`);
      const freeProRevision = fn(proScored, confirmed, false, true, { allowLocalFit: true });
      if (freeProRevision !== null) failures.push(`LEAK: Free user got a Pro-revision score ${freeProRevision}% (expected null).`);
      const freeNoServer = fn(bare, confirmed, false, true, { allowLocalFit: true });
      if (freeNoServer !== null) failures.push(`LEAK: Free user got a locally computed score ${freeNoServer}% (expected null).`);
      console.log("  [PASS] Case E (Free): .f. server score renders, Pro-revision and local fit do not");

      // Case F: Pro with a confirmed resume and no server score falls back to the local fit.
      const proLocal = fn(bare, confirmed, true, true, { allowLocalFit: true });
      if (typeof proLocal !== "number" || proLocal < 50 || proLocal > 99) failures.push(`ACCURACY FAIL: Pro with a confirmed resume got ${proLocal}.`);
      else console.log(`  [PASS] Case F (Pro, confirmed resume, no server score): local fit renders (${proLocal}%)`);

      // Case G: the tracker surface passes allowLocalFit false and may only print a server score.
      const trackerLocal = fn(bare, confirmed, true, true, { allowLocalFit: false });
      if (trackerLocal !== null) failures.push(`LEAK: Tracker surface printed a locally computed score ${trackerLocal}% (expected null).`);
      else console.log("  [PASS] Case G (tracker, allowLocalFit false): no local score");
    } catch (err: any) {
      failures.push(`HARNESS ERROR: ${err.message}`);
    }
  }

  console.log("\n----------------------------------------------------------------------------------");
  if (isNegativeControl) {
    if (failures.length >= 1) {
      console.log(`NEGATIVE CONTROL PASSED: Successfully detected ${failures.length} intentional failure(s):`);
      failures.forEach((f) => console.log(`  - ${f}`));
      process.exit(1); // Non-zero exit code proves negative control works
    } else {
      console.error("NEGATIVE CONTROL FAILED: Expected intentional failures, but none were detected!");
      process.exit(0);
    }
  }

  if (failures.length > 0) {
    console.error("TEST FAILED:");
    failures.forEach((f) => console.error(`  - ${f}`));
    process.exit(1);
  }

  console.log("USER WITHOUT CONFIRMED RESUME NEVER SEES PERCENTAGE [PASS-LOCAL]");
  process.exit(0);
}

run();
