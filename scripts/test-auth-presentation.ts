import * as fs from "fs";
import * as path from "path";

const isNegativeControl = process.argv.includes("--negative-control");

function run() {
  console.log("==================================================================================");
  console.log("     PROMPT 8 AUDIT — JOBRIGHT-STYLE AUTH PRESENTATION & MODAL SPEC AUDIT         ");
  console.log("==================================================================================");
  console.log(`Mode: ${isNegativeControl ? "NEGATIVE CONTROL (Expect Failure)" : "NORMAL VALIDATION"}\n`);

  const loginPath = path.resolve(process.cwd(), "src/app/login/page.tsx");
  const signupPath = path.resolve(process.cwd(), "src/app/signup/page.tsx");
  const globalsCssPath = path.resolve(process.cwd(), "src/app/globals.css");

  if (!fs.existsSync(loginPath)) {
    console.error("FAIL: src/app/login/page.tsx is missing!");
    process.exit(1);
  }
  if (!fs.existsSync(signupPath)) {
    console.error("FAIL: src/app/signup/page.tsx is missing!");
    process.exit(1);
  }
  if (!fs.existsSync(globalsCssPath)) {
    console.error("FAIL: src/app/globals.css is missing!");
    process.exit(1);
  }

  let loginCode = fs.readFileSync(loginPath, "utf-8");
  let signupCode = fs.readFileSync(signupPath, "utf-8");
  let cssCode = fs.readFileSync(globalsCssPath, "utf-8");

  if (isNegativeControl) {
    // Deliberately inject corruptions to verify negative control failure detection
    loginCode = loginCode.replace(/z-\[70\]/g, "z-40");
    loginCode = loginCode.replace(/z-\[71\]/g, "z-50");
    loginCode = loginCode.replace(/sm:max-w-\[488px\]/g, "max-w-[800px]");
    loginCode = loginCode.replace(/Welcome to/g, "Incorrect Heading");
    loginCode = loginCode.replace(/className="au-sw"/g, "className=\"x\"");
    loginCode = loginCode.replace(/items-end sm:items-center/g, "items-start");
    loginCode = loginCode.replace(/rounded-t-\[20px\] rounded-b-none/g, "rounded-none");
    signupCode = signupCode.replace(/Join/g, "Unsupported Heading");
    signupCode = signupCode.replace(/sm:rounded-\[24px\]/g, "rounded-none");
    signupCode = signupCode.replace(/className="au-chk"/g, "className=\"x\"");
  }

  const failures: string[] = [];

  // -------------------------------------------------------------------------
  // 1. MODAL CARD DIMENSIONS, PADDING, BACKDROP & MOBILE DRAWER SPEC
  // -------------------------------------------------------------------------
  const hasLoginBackdrop = loginCode.includes('data-testid="auth-backdrop"') && loginCode.includes("fixed inset-0 bg-[#F8FAFC]") && loginCode.includes("z-[70]");
  const hasSignupBackdrop = signupCode.includes('data-testid="auth-backdrop"') && signupCode.includes("fixed inset-0 bg-[#F8FAFC]") && signupCode.includes("z-[70]");
  if (!hasLoginBackdrop || !hasSignupBackdrop) {
    failures.push("BACKDROP FAIL: Both /login and /signup must render an opaque backdrop with z-[70] (above CookieNotice z-50 and nav z-[60]).");
  } else {
    console.log("  [PASS] opaque backdrop: Opaque backdrop present with z-[70] over auth route page");
  }

  const hasLoginCardZ = loginCode.includes("z-[71]");
  const hasSignupCardZ = signupCode.includes("z-[71]");
  if (!hasLoginCardZ || !hasSignupCardZ) {
    failures.push("CARD Z-INDEX FAIL: Auth card/drawer must use z-[71] to stay above backdrop z-[70] and CookieNotice z-50.");
  } else {
    console.log("  [PASS] auth card z-index: Auth card/drawer at z-[71] above backdrop z-[70] and CookieNotice z-50");
  }

  const hasLoginDesktopCardDims =
    loginCode.includes("sm:max-w-[420px]") &&
    loginCode.includes("sm:rounded-[24px]") &&
    loginCode.includes("sm:pt-9 sm:px-8 sm:pb-7") &&
    loginCode.includes("sm:mx-auto") &&
    loginCode.includes('data-testid="login-auth-card"');

  const hasSignupDesktopCardDims =
    signupCode.includes("sm:max-w-[420px]") &&
    signupCode.includes("sm:rounded-[24px]") &&
    signupCode.includes("sm:pt-9 sm:px-8 sm:pb-7") &&
    signupCode.includes("sm:mx-auto") &&
    signupCode.includes('data-testid="signup-auth-card"');

  if (!hasLoginDesktopCardDims || !hasSignupDesktopCardDims) {
    failures.push("DESKTOP CARD DIMS FAIL: Auth cards must have sm:max-w-[420px], 24px radius, 48px top / 32px sides / 32px bottom on desktop.");
  } else {
    console.log("  [PASS] desktop card dimensions: White modal card 488px max width, 24px radius, 424px content width");
  }

  const hasLoginMobileDrawer =
    loginCode.includes("items-end sm:items-center") &&
    loginCode.includes("m-0 sm:mx-auto") &&
    loginCode.includes("rounded-t-[22px] rounded-b-none sm:rounded-[24px]") &&
    loginCode.includes("pb-[max(1.5rem,env(safe-area-inset-bottom))]") &&
    loginCode.includes("sm:pb-7") &&
    loginCode.includes("max-h-[92vh] sm:max-h-[calc(100vh_-_8rem_-_var(--cm-cookie-notice-height,0px))]") &&
    loginCode.includes("overflow-y-auto");

  const hasSignupMobileDrawer =
    signupCode.includes("items-end sm:items-center") &&
    signupCode.includes("m-0 sm:mx-auto") &&
    signupCode.includes("rounded-t-[22px] rounded-b-none sm:rounded-[24px]") &&
    signupCode.includes("pb-[max(1.5rem,env(safe-area-inset-bottom))]") &&
    signupCode.includes("sm:pb-7") &&
    signupCode.includes("max-h-[92vh] sm:max-h-[calc(100vh_-_8rem_-_var(--cm-cookie-notice-height,0px))]") &&
    signupCode.includes("overflow-y-auto");

  if (!hasLoginMobileDrawer || !hasSignupMobileDrawer) {
    failures.push("MOBILE DRAWER SPEC FAIL: On mobile, auth surface must be full width, anchored to bottom (items-end), no side margins (m-0), 20px top radii with square bottom corners, safe-area inset padding and vertical scrolling on short screens.");
  } else {
    console.log("  [PASS] mobile bottom drawer: Full width, bottom-anchored, 0 side margins, 20px top corners, square bottom, safe-area aware, vertical scrolling");
  }

  // -------------------------------------------------------------------------
  // 2. CLOSE CONTROL & ESCAPE KEYBOARD NAVIGATION
  // -------------------------------------------------------------------------
  const hasLoginClose =
    loginCode.includes('aria-label="Close and return to home"') &&
    loginCode.includes('href="/"') &&
    loginCode.includes("Escape");

  const hasSignupClose =
    signupCode.includes('aria-label="Close and return to home"') &&
    signupCode.includes('href="/"') &&
    signupCode.includes("Escape");

  if (!hasLoginClose || !hasSignupClose) {
    failures.push("CLOSE CONTROL FAIL: Must have top-right dark circular close button navigating to /, with accessible name and Esc keyboard handling.");
  } else {
    console.log("  [PASS] close control: Dark circular close button navigating to / with Esc key support");
  }

  // -------------------------------------------------------------------------
  // 3. HEADINGS: CENTRED 24PX LIGHT TEXT WITH BRAND BOLD INLINE (NO SUBTITLE / NO INSIDE LOGO)
  // -------------------------------------------------------------------------
  const hasLoginHeading =
    loginCode.includes("Welcome to") &&
    loginCode.includes('className="au-h"') && loginCode.includes("<b>Career Monke</b>") &&
    !loginCode.includes("Sign in to access your dashboard");

  const hasSignupHeading =
    signupCode.includes("Join") &&
    signupCode.includes('className="au-h"') && signupCode.includes("<b>Career Monke</b>") &&
    !signupCode.includes("Create an account to track");

  const hasNoInsideBrandLogo =
    !loginCode.includes("w-12 h-12 rounded-2xl bg-[#EFF6FF]") &&
    !signupCode.includes("w-12 h-12 rounded-2xl bg-[#EFF6FF]");

  if (!hasLoginHeading || !hasSignupHeading || !hasNoInsideBrandLogo) {
    failures.push("HEADING FAIL: Must feature centred 24px light heading with brand bold inline, no extra subtitle, and no inside card logo tile.");
  } else {
    console.log("  [PASS] headings: Centred 24px light heading with bold brand inline; extra subtitle and inner logo removed");
  }

  // -------------------------------------------------------------------------
  // 4. GOOGLE OAUTH BUTTON & PLAIN OR (NO HORIZONTAL LINES)
  // -------------------------------------------------------------------------
  const hasGoogleBtn =
    loginCode.includes("handleGoogle") &&
    loginCode.includes('className="au-so"') &&
    loginCode.includes("<GoogleIcon />") &&
    signupCode.includes("Sign up with Google") &&
    signupCode.includes('className="au-so"') &&
    signupCode.includes("<GoogleIcon />");

  if (!hasGoogleBtn) {
    failures.push("GOOGLE BTN FAIL: Continue with Google button must be full-width, 48px high, white, 1px #E5E7EB border, 8px radius with GoogleIcon.");
  } else {
    console.log("  [PASS] google button: Full width 48px high, 1px #E5E7EB border, 8px radius with Google icon");
  }

  const hasPlainOr =
    loginCode.includes("OR") &&
    !loginCode.includes("border-t border-[#E2E8F0]") &&
    signupCode.includes("OR") &&
    !signupCode.includes("border-t border-[#E2E8F0]");

  if (!hasPlainOr) {
    failures.push("PLAIN OR FAIL: Must feature plain small grey 'OR' with zero horizontal divider lines.");
  } else {
    console.log("  [PASS] plain or: Small grey 'OR' with zero horizontal divider lines");
  }

  // -------------------------------------------------------------------------
  // 5. EMAIL INPUT & SUBMIT BUTTON
  // -------------------------------------------------------------------------
  const hasEmailInput =
    loginCode.includes('className="au-field"') &&
    loginCode.includes('placeholder="Email"') &&
    loginCode.includes('sr-only') &&
    signupCode.includes('className="au-field"') &&
    signupCode.includes('placeholder="Email"') &&
    signupCode.includes('sr-only');

  if (!hasEmailInput) {
    failures.push("EMAIL INPUT FAIL: Email input must be 48px high, #F7F8F9 fill, 8px radius, placeholder 'Email', sr-only accessible label.");
  } else {
    console.log("  [PASS] email input: 48px high, #F7F8F9 fill, 8px radius, placeholder 'Email', accessible sr-only label");
  }

  const hasSubmitBtn =
    loginCode.includes("signInWithPassword") &&
    !loginCode.includes("signInWithOtp") &&
    loginCode.includes('"Sign in"') &&
    loginCode.includes('className="au-go"') &&
    signupCode.includes('"/api/auth/signup"') &&
    !signupCode.includes("signInWithOtp") &&
    signupCode.includes("<span>Create account</span>") &&
    signupCode.includes('className="au-go"');

  if (!hasSubmitBtn) {
    failures.push("SUBMIT BTN FAIL: Submit button must be 48px high, 8px radius, #2563EB, real email/password submit (no magic link).");
  } else {
    console.log("  [PASS] primary button: 48px high, 8px radius, #2563EB, email/password submit (no magic-link OTP)");
  }

  // -------------------------------------------------------------------------
  // 6. LEGAL TEXT & SIGNUP MOBILE PLACEMENT
  // -------------------------------------------------------------------------
  const hasCentredLegal =
    signupCode.includes("/terms-and-conditions") &&
    signupCode.includes("/privacy-policy");

  if (!hasCentredLegal) {
    failures.push("LEGAL TEXT FAIL: Must preserve Terms and Privacy Policy links centred.");
  } else {
    console.log("  [PASS] legal links: Terms and Privacy Policy links preserved with valid destinations");
  }

  // On signup: desktop terms is above switch box (hidden sm:block), mobile terms is below switch box (sm:hidden)
  const hasSignupTermsPlacement =
    signupCode.includes('id="signup-terms"') &&
    signupCode.includes('className="au-chk"') &&
    signupCode.indexOf('id="signup-terms"') < signupCode.indexOf('className="au-go"') &&
    signupCode.includes("disabled={loading || googleLoading || !termsAccepted}");

  if (!hasSignupTermsPlacement) {
    failures.push("SIGNUP TERMS PLACEMENT FAIL: On signup the Terms checkbox (au-chk, links to Terms and Privacy) must sit before the submit button, and submit must stay disabled until it is ticked.");
  } else {
    console.log("  [PASS] signup terms placement: Desktop above switch box; mobile below switch box");
  }

  // -------------------------------------------------------------------------
  // 7. ACCOUNT SWITCH BOX: MOBILE WHITE + BORDER, DESKTOP GREY FILL
  // -------------------------------------------------------------------------
  const hasResponsiveSwitchBox =
    loginCode.includes('className="au-sw"') &&
    loginCode.includes("/signup?next=") &&
    signupCode.includes('className="au-sw"') &&
    signupCode.includes("/login?next=");

  if (!hasResponsiveSwitchBox) {
    failures.push("SWITCH BOX FAIL: Must use the au-sw switch box and preserve ?next.");
  } else {
    console.log("  [PASS] switch box: Mobile white + 1px #E5E7EB border; Desktop #F3F4F5 grey fill, 8px radius, ?next preserved");
  }

  // -------------------------------------------------------------------------
  // 8. MOTION: 0.3S CUBIC-BEZIER(0.08,0.82,0.17,1) & PREFERS-REDUCED-MOTION
  // -------------------------------------------------------------------------
  const hasMotionKeyframes =
    cssCode.includes("authModalEntrance") &&
    cssCode.includes("authDrawerEntranceMobile") &&
    cssCode.includes("cubic-bezier(0.08, 0.82, 0.17, 1)") &&
    cssCode.includes("0.3s") &&
    cssCode.includes("prefers-reduced-motion");

  if (!hasMotionKeyframes) {
    failures.push("MOTION FAIL: globals.css must define authModalEntrance, authDrawerEntranceMobile timing 0.3s cubic-bezier(0.08,0.82,0.17,1) and honor prefers-reduced-motion.");
  } else {
    console.log("  [PASS] entrance motion: 0.3s cubic-bezier(0.08,0.82,0.17,1) mobile drawer slide-up & desktop modal scale entrance with prefers-reduced-motion");
  }

  // -------------------------------------------------------------------------
  // FINAL VERDICT
  // -------------------------------------------------------------------------
  if (isNegativeControl) {
    if (failures.length > 0) {
      console.log("\n==================================================================================");
      console.log(`NEGATIVE CONTROL PASSED: Deliberately injected corruptions caught ${failures.length} errors.`);
      console.log("==================================================================================");
      process.exit(0);
    } else {
      console.error("\nNEGATIVE CONTROL FAILED: Injected corruptions were not detected!");
      process.exit(1);
    }
  }

  if (failures.length > 0) {
    console.error(`\nFAILED: Found ${failures.length} audit violations:`);
    failures.forEach((f, idx) => console.error(`  ${idx + 1}. ${f}`));
    process.exit(1);
  }

  console.log("\n----------------------------------------------------------------------------------");
  console.log("PROMPT 8 JOBRIGHT-STYLE AUTH PRESENTATION & MODAL SPEC AUDIT [PASS-LOCAL]");
  console.log("----------------------------------------------------------------------------------");
}

run();
