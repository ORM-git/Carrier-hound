/**
 * Verification Suite for Razorpay Review Frontend Changes (/pricing, /about, Terms, Footers)
 *
 * Usage:
 *   npx tsx scripts/test-razorpay-pricing-about.ts
 *   npx tsx scripts/test-razorpay-pricing-about.ts --negative-control
 */

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";

import { middleware, PUBLIC_ROUTES, PROTECTED_ROUTES } from "../src/middleware";
import { PLANS, PLAN_PRICING, formatPriceINR } from "../src/config/plans";
import PricingPage from "../src/app/pricing/page";
import AboutUsPage from "../src/app/about/page";
import TermsPage from "../src/app/terms-and-conditions/page";
import PrivacyPolicyPage from "../src/app/privacy-policy/page";
import Footer from "../src/components/Footer";

const mockRouter: any = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
};

function renderWithPathname(element: React.ReactElement, pathname: string): string {
  return renderToStaticMarkup(
    React.createElement(
      AppRouterContext.Provider,
      { value: mockRouter },
      React.createElement(PathnameContext.Provider, { value: pathname }, element)
    )
  );
}

function stripTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function runTests() {
  console.log("================================================================================");
  console.log("   RAZORPAY REVIEW FRONTEND SUITE (/pricing, /about, Terms, Footers)           ");
  console.log("================================================================================");

  const isNegativeControl = process.argv.includes("--negative-control");
  if (isNegativeControl) {
    console.log("\n[NEGATIVE CONTROL] Asserting intentional failure condition...");
    const fakePricingText = "Get early access to Planned add-on packs valid for 60 days";
    assert.strictEqual(
      /early[\s-]*access/i.test(fakePricingText),
      false,
      "Negative control expected failure: 'early access' string detected on pricing page"
    );
    return;
  }

  // ---------------------------------------------------------------------------
  // 1. Auth Gating: Signed-out /pricing and /about load without redirect;
  //    all protected routes still redirect when signed out
  // ---------------------------------------------------------------------------
  console.log("\n1. Verifying middleware auth gating for signed-out visitors...");
  assert.ok(PUBLIC_ROUTES.includes("/pricing"), "PUBLIC_ROUTES must include /pricing");
  assert.ok(PUBLIC_ROUTES.includes("/about"), "PUBLIC_ROUTES must include /about");

  for (const publicRoute of ["/pricing", "/about"]) {
    const req = new NextRequest(`https://careermonke.com${publicRoute}`, { method: "GET" });
    const res = await middleware(req);
    assert.strictEqual(
      res.status,
      200,
      `Signed-out GET ${publicRoute} must return 200 without redirect, got ${res.status}`
    );
    assert.strictEqual(
      res.headers.get("location"),
      null,
      `Signed-out GET ${publicRoute} must have no Location redirect header`
    );
    console.log(`  [PASS-LOCAL] Signed-out ${publicRoute} -> 200 OK (no redirect)`);
  }

  for (const protectedRoute of PROTECTED_ROUTES) {
    const req = new NextRequest(`https://careermonke.com${protectedRoute}`, { method: "GET" });
    const res = await middleware(req);
    assert.strictEqual(
      res.status,
      307,
      `Signed-out GET ${protectedRoute} must still redirect (307), got ${res.status}`
    );
    const location = res.headers.get("location") || "";
    assert.ok(
      location.includes("/early-access") || location.includes("/login"),
      `Signed-out GET ${protectedRoute} must redirect to auth/gate, got ${location}`
    );
    console.log(`  [PASS-LOCAL] Protected route ${protectedRoute} still redirects (307 -> ${location})`);
  }

  // ---------------------------------------------------------------------------
  // 2. Navbar and Footer Links: "Pricing" -> /pricing, "About Us" -> /about
  // ---------------------------------------------------------------------------
  console.log("\n2. Verifying navbar and footer 'Pricing' (/pricing) and 'About Us' (/about) links...");
  const rootDir = path.resolve(__dirname, "..");
  const guideHeaderSrc = fs.readFileSync(path.join(rootDir, "src/components/GuideHeader.tsx"), "utf-8");
  const appTopBarSrc = fs.readFileSync(path.join(rootDir, "src/components/shell/AppTopBar.tsx"), "utf-8");
  const appIconRailSrc = fs.readFileSync(path.join(rootDir, "src/components/shell/AppIconRail.tsx"), "utf-8");
  const footerSrc = fs.readFileSync(path.join(rootDir, "src/components/Footer.tsx"), "utf-8");

  assert.ok(guideHeaderSrc.includes('href="/pricing"'), "GuideHeader must link to /pricing");
  assert.ok(appTopBarSrc.includes('href="/pricing"'), "AppTopBar must link to /pricing");
  assert.ok(appIconRailSrc.includes('href: "/pricing"'), "AppIconRail must link to /pricing");

  const landingFooterHtml = renderWithPathname(React.createElement(Footer), "/");
  const publicFooterHtml = renderWithPathname(React.createElement(Footer), "/pricing");

  assert.ok(
    landingFooterHtml.includes('href="/pricing"') && !footerSrc.includes('href="/early-access" prefetch={false} className={landingFooterLinkClass}>\n                    Pricing & Plans'),
    "Landing footer 'Pricing & Plans' link must go straight to /pricing"
  );
  assert.ok(landingFooterHtml.includes('href="/about"'), "Landing footer must include 'About Us' link (/about)");
  assert.ok(publicFooterHtml.includes('href="/pricing"'), "Public footer must include 'Pricing' link (/pricing)");
  assert.ok(publicFooterHtml.includes('href="/about"'), "Public footer must include 'About Us' link (/about)");

  for (const relFile of [
    "src/app/privacy-policy/page.tsx",
    "src/app/terms-and-conditions/page.tsx",
    "src/app/refund-policy/page.tsx",
    "src/app/contact/page.tsx",
    "src/app/about/page.tsx",
  ]) {
    const src = fs.readFileSync(path.join(rootDir, relFile), "utf-8");
    assert.ok(
      !src.includes('from "@/components/Footer"') && !src.includes("<Footer"),
      `${relFile} must not render the shared site Footer (removed, owner 6 Dec 2026)`
    );
  }
  console.log("  [PASS-LOCAL] Navbar and footer 'Pricing' and 'About Us' links verified across public pages.");

  // ---------------------------------------------------------------------------
  // 3. /pricing Page: Configured Plans, Prices, Limits, Payments OFF,
  //    No "early access", no "coming soon", no add-on packs
  // ---------------------------------------------------------------------------
  console.log("\n3. Verifying /pricing rendered content, plans, add-on packs, and payments OFF...");
  const pricingSrc = fs.readFileSync(path.join(rootDir, "src/app/pricing/page.tsx"), "utf-8");
  const pricingHtml = renderWithPathname(React.createElement(PricingPage), "/pricing");
  const pricingText = stripTags(pricingHtml);
  const RENEWAL_CARD_LINE: Record<string, string> = {
    weekly: "Auto-renews weekly",
    monthly: "Auto-renews monthly",
    quarterly: "Auto-renews every 3 months",
  };

  // Every configured paid plan name, INR price, and quota subLine
  for (const plan of PLANS) {
    assert.ok(pricingText.includes(plan.name), `/pricing must display plan name '${plan.name}'`);
    assert.ok(
      pricingText.includes(formatPriceINR(plan.price)),
      `/pricing must display configured INR price '${formatPriceINR(plan.price)}' for ${plan.name}`
    );
    // All three cards state their renewal (owner, 30 Dec 2026), each in its own period's words, so no card can go
    // back to describing a plan as one-time while the FAQ says it renews.
    const durationLine = RENEWAL_CARD_LINE[plan.id] ?? `${PLAN_PRICING[plan.id].duration_days} days access`;
    assert.ok(
      pricingText.includes(durationLine),
      `/pricing must display '${durationLine}' for ${plan.name}`
    );
  }
  // Job-listing only: no Free strip, AI quota summary or usage "sets"
  for (const removed of ["Free Plan", "AI resume", "AI cover letter", "Separate usage pools", "sets/", "Add-on", "add-on", "60-day", "₹149"]) {
    assert.strictEqual(pricingText.includes(removed), false, `/pricing must not display '${removed}'`);
  }
  const plansSrc = fs.readFileSync(path.join(rootDir, "src/config/plans.ts"), "utf-8");
  assert.strictEqual(
    /1\s*set\s*=\s*1\s*job\s*extraction/i.test(pricingSrc) ||
      /1\s*set\s*=\s*1\s*job\s*extraction/i.test(plansSrc) ||
      /1\s*set\s*=\s*1\s*job\s*extraction/i.test(pricingText),
    false,
    "Inaccurate '1 set = 1 job extraction + ...' wording must not appear in pricing page or plans config"
  );

  // Payments strictly OFF: no checkout / Razorpay calls, buttons disabled
  assert.strictEqual(
    pricingSrc.includes("/api/billing/razorpay"),
    false,
    "/pricing source must not call /api/billing/razorpay"
  );
  assert.strictEqual(
    pricingSrc.includes("loadRazorpayScript"),
    false,
    "/pricing source must not reference loadRazorpayScript"
  );
  assert.strictEqual(
    /<a[^>]*>Upgrade<\/a>/.test(pricingHtml),
    false,
    "Plan Upgrade buttons on /pricing must not be anchor links that redirect signed-out users"
  );
  const disabledUpgradeButtons = pricingHtml.match(/<button[^>]*disabled[^>]*>Upgrade<\/button>/g) || [];
  assert.strictEqual(
    disabledUpgradeButtons.length,
    3,
    `Expected 3 disabled Upgrade buttons (one per plan card), got ${disabledUpgradeButtons.length}`
  );

  // No "early access" wording on /pricing, and "Payments will open soon." present
  assert.strictEqual(
    /early[\s-]*access/i.test(pricingSrc),
    false,
    "src/app/pricing/page.tsx must contain zero 'early access' strings"
  );
  assert.strictEqual(
    /early[\s-]*access/i.test(pricingText),
    false,
    "Rendered /pricing text must contain zero 'early access' strings"
  );
  assert.strictEqual(
    /coming soon|opening soon|open soon/i.test(pricingText),
    false,
    "/pricing must not contain any 'coming soon' wording"
  );
  assert.ok(
    pricingText.includes("Payments are currently unavailable."),
    "/pricing must explain that payments are unavailable while billing is off"
  );

  // Add-on packs are no longer sold on /pricing
  assert.strictEqual(pricingText.includes("Add-on Packs"), false, "/pricing must not include an 'Add-on Packs' section");
  assert.strictEqual(/extra generations/i.test(pricingText), false, "/pricing must not list add-on generations");
  console.log("  [PASS-LOCAL] /pricing job-listing plans, prices, durations and disabled buttons verified.");

  // ---------------------------------------------------------------------------
  // 4. Terms (/terms-and-conditions): Add-on Wording Updated, Auto-Renewal Untouched
  // ---------------------------------------------------------------------------
  console.log("\n4. Verifying Terms (/terms-and-conditions) add-on wording and auto-renewal preservation...");
  const termsHtml = renderWithPathname(React.createElement(TermsPage), "/terms-and-conditions");
  const termsText = stripTags(termsHtml);
  const privacyHtml = renderWithPathname(React.createElement(PrivacyPolicyPage), "/privacy-policy");
  const privacyText = stripTags(privacyHtml);

  assert.strictEqual(
    /planned/i.test(termsText),
    false,
    "/terms-and-conditions must not contain the word 'Planned'"
  );
  assert.strictEqual(
    /60 days after purchase/i.test(termsText),
    false,
    "/terms-and-conditions must no longer say '60 days after purchase'"
  );
  assert.ok(
    termsText.includes("expire together with the subscription"),
    "/terms-and-conditions must state that add-on packs expire together with the subscription"
  );
  assert.ok(
    /all three plans renew automatically/i.test(termsText),
    "/terms-and-conditions must state that all three plans renew automatically (owner, 30 Dec 2026)"
  );
  for (const clause of [/299[^.]{0,40}every week[^.]{0,40}52 cycles/i, /499[^.]{0,40}every month[^.]{0,40}12 cycles/i, /1,079[^.]{0,40}every 3 months[^.]{0,40}4 cycles/i]) {
    assert.ok(clause.test(termsText), `/terms-and-conditions must state the renewal ${clause}`);
  }
  assert.ok(
    privacyText.includes("Privacy Policy"),
    "/privacy-policy must render cleanly"
  );
  console.log("  [PASS-LOCAL] /terms-and-conditions add-on wording and auto-renewal updated.");

  // ---------------------------------------------------------------------------
  // 5. /about (About Us) Public Page Content & Prohibited Terms Check
  // ---------------------------------------------------------------------------
  console.log("\n5. Verifying /about (About Us) content and prohibited terms...");
  const aboutHtml = renderWithPathname(React.createElement(AboutUsPage), "/about");
  const aboutText = stripTags(aboutHtml);

  // Re-pinned 29 Dec 2026 to the rebuilt About page's own words. The old pins asserted the previous copy word for word
  // ("About Us" heading, "small team building an AI job-search tool for job seekers"), which the rebuild replaced with
  // the hero below. The checks stay: the page still has to name itself and still has to say who runs it and what it
  // does, so this is the same assertion against the copy that is actually served, not a looser one.
  assert.ok(aboutText.includes("About Career Monke"), "/about must render its 'About Career Monke' heading");
  assert.ok(
    aboutText.includes("run by a small team at Olive Ridley Media"),
    "/about must say the site is run by a small team at Olive Ridley Media"
  );
  assert.ok(/find jobs/i.test(aboutText), "/about must mention helping find jobs");
  // REMOVED 29 Dec 2026, deliberately, not quietly: this asserted "tailor resumes per job". The owner's instruction that
  // day was that AI tailoring and tailored cover letters appear nowhere on the site, any page, any plan, so the rebuilt
  // About drops the claim and a pin requiring it would now demand copy the page must not carry. Nothing replaced it -
  // there is no tailoring sentence to assert.
  // Re-pinned 29 Dec 2026: this asserted "tracking applications". The rebuilt About describes what the site does in
  // three cards - find jobs, save what fits, apply on the employer's site - and does not describe the tracker. The
  // tracker itself is untouched and still lives behind its own tab; this pin is about what /about says, so it now
  // asserts the card that is actually on the page rather than copy the page no longer carries.
  assert.ok(aboutText.includes("Apply on the employer"), "/about must say an application goes to the employer's own site");
  assert.ok(
    aboutHtml.includes("mailto:support@careermonke.com") &&
      aboutText.includes("support@careermonke.com"),
    "/about must include a contact email line using support@careermonke.com"
  );

  const bannedAboutPatterns: Array<[string, RegExp]> = [
    ["backend", /\bbackend\b/i],
    ["scraper/scrapers", /\bscrapers?\b/i],
    ["crawler/crawling", /\bcrawl(?:er|ing)?\b/i],
    ["job sources (Greenhouse/Lever/Ashby/Workday)", /\b(?:greenhouse|lever|ashby|workday)\b/i],
    ["tech stack (Next.js/React/Supabase/Postgres/Groq/TypeScript)", /\b(?:next\.?js|react|supabase|postgres(?:ql)?|groq|typescript|tailwind|netlify)\b/i],
    ["investors/funding", /\b(?:investors?|venture|funded|seed round|series [a-z])\b/i],
    ["testimonials", /\btestimonials?\b/i],
    ["No.1 / #1 claims", /\b(?:no\.?\s*1|#1)\b/i],
  ];
  for (const [label, pattern] of bannedAboutPatterns) {
    assert.strictEqual(
      pattern.test(aboutText),
      false,
      `/about must NOT mention ${label} (matched ${pattern} in "${aboutText}")`
    );
  }
  console.log("  [PASS-LOCAL] /about copy and prohibited terms verified.");

  // ---------------------------------------------------------------------------
  // 6. Negative Control Subprocess Verification
  // ---------------------------------------------------------------------------
  console.log("\n6. Running negative control subprocess check...");
  const negRes = spawnSync(process.execPath, ["-r", "tsx", __filename, "--negative-control"], {
    encoding: "utf-8",
    env: process.env,
  });
  assert.notStrictEqual(
    negRes.status,
    0,
    "Negative control subprocess must exit with a non-zero status code"
  );
  console.log(`  [PASS-LOCAL] Negative control exited non-zero (${negRes.status}) as expected.`);

  console.log("\n================================================================================");
  console.log("   ALL RAZORPAY REVIEW FRONTEND TESTS PASSED [PASS-LOCAL]                      ");
  console.log("================================================================================");
}

runTests().catch((err) => {
  console.error("\n[FAIL] Razorpay Review Frontend Suite Error:\n", err);
  process.exit(1);
});
