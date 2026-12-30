/**
 * scripts/test-policy-pages.ts
 *
 * Verification suite for the 4 Career Monke legal & policy routes:
 * 1. /terms-and-conditions (Google Doc Tab 1)
 * 2. /privacy-policy and /privacy (Google Doc Tab 2)
 * 3. /contact (Google Doc Tab 3)
 * 4. /refund-policy ("Cancellation & Refund Policy")
 *
 * Phrase lists updated 2026-11-06 for the Razorpay-review copy (PR #350).
 * NOTE: the source Google Doc tabs still carry the old copy and need the
 * same update owner-side; this suite now asserts the revised pages.
 *
 * Strict negative control included per permanent rules.
 */

import assert from "assert";
import fs from "fs";
import path from "path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { spawnSync } from "child_process";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";

import TermsPage from "../src/app/terms-and-conditions/page";
import PrivacyPolicyPage from "../src/app/privacy-policy/page";
import ContactUsPage from "../src/app/contact/page";
import RefundPolicyPage from "../src/app/refund-policy/page";
import sitemap from "../src/app/sitemap";
import { PREPAID_PRICE_SUMMARY } from "../src/config/plans";

const IS_NEGATIVE_CONTROL = process.argv.includes("--negative-control");

const mockRouter: any = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
};

// Pathname context helper (the shared <Footer /> is no longer rendered on policy pages, owner 6 Dec 2026).
function renderWithPathname(element: React.ReactElement, pathname: string): string {
  return renderToStaticMarkup(
    React.createElement(
      AppRouterContext.Provider,
      { value: mockRouter },
      React.createElement(PathnameContext.Provider, { value: pathname }, element)
    )
  );
}

async function main() {
  console.log("================================================================================");
  console.log("       CAREERMONKE 4 LEGAL & POLICY ROUTES COMPLIANCE VERIFICATION SUITE       ");
  console.log("================================================================================\n");

  if (IS_NEGATIVE_CONTROL) {
    console.log("[NEGATIVE CONTROL MODE] Intentionally testing negative control assertion...");
    assert.strictEqual(
      "expected phrase",
      "non-existent phrase",
      "Negative control triggered intentional mismatch to prove non-zero exit."
    );
    return;
  }

  // 0. Negative Control Verification via Subprocess
  console.log("0. Spawning negative control child process to verify non-zero exit on failure...");
  const tsxNeg = spawnSync("npx", ["tsx", "scripts/test-policy-pages.ts", "--negative-control"], {
    encoding: "utf8",
    shell: true,
  });
  assert.strictEqual(tsxNeg.status, 1, `Negative control must exit with code 1 (got ${tsxNeg.status})`);
  console.log("  [PASS-LOCAL] Negative control exited with code 1\n");

  // 1. Render All 4 Target Policy Pages via react-dom/server
  console.log("1. Rendering all 4 policy pages to static markup via react-dom/server...");

  const termsHtml = renderWithPathname(React.createElement(TermsPage), "/terms-and-conditions");
  assert.ok(termsHtml && termsHtml.length > 500, "TermsPage must render non-empty HTML");
  console.log(`  [PASS-LOCAL] /terms-and-conditions rendered successfully (${termsHtml.length} bytes)`);

  const privacyHtml = renderWithPathname(React.createElement(PrivacyPolicyPage), "/privacy-policy");
  assert.ok(privacyHtml && privacyHtml.length > 500, "PrivacyPolicyPage must render non-empty HTML");
  console.log(`  [PASS-LOCAL] /privacy-policy rendered successfully (${privacyHtml.length} bytes)`);

  const contactHtml = renderWithPathname(React.createElement(ContactUsPage), "/contact");
  assert.ok(contactHtml && contactHtml.length > 200, "ContactUsPage must render non-empty HTML");
  console.log(`  [PASS-LOCAL] /contact rendered successfully (${contactHtml.length} bytes)`);

  const refundHtml = renderWithPathname(React.createElement(RefundPolicyPage), "/refund-policy");
  assert.ok(refundHtml && refundHtml.length > 200, "RefundPolicyPage must render non-empty HTML");
  console.log(`  [PASS-LOCAL] /refund-policy rendered successfully (${refundHtml.length} bytes)`);

  // 2. /terms-and-conditions Key Phrases (Google Doc Tab 1)
  console.log("\n2. Verifying /terms-and-conditions key phrases (Google Doc Tab 1)...");
  const termsPhrases = [
    "Terms and Conditions",
    "Olive Ridley Media Private Limited",
    "Career Monke",
    "1. Services Provided",
    "2. Eligibility and User Accounts",
    "3. Plans, Pricing, and Add-ons",
    "company career pages",
    "Current prices are shown on the",
    "Pricing page",
    "All three plans renew automatically",
    "Add-on packs:",
    "expire together with the subscription",
    "Razorpay",
    "4. Cancellation, Renewal, and Access After Cancellation",
    "Cancellation &amp; Refund Policy",
    "5. Intellectual Property &amp; Acceptable Use",
    "6. Limitation of Liability &amp; Disclaimer",
    "7. Governing Law and Jurisdiction",
    "Bhubaneswar, India",
  ];
  for (const phrase of termsPhrases) {
    assert.ok(termsHtml.includes(phrase), `/terms-and-conditions must contain "${phrase}"`);
    console.log(`  [PASS-LOCAL] /terms-and-conditions contains: "${phrase}"`);
  }
  assert.ok(!termsHtml.includes("Stripe"), "/terms-and-conditions must NOT contain Stripe (Razorpay only)");
  console.log('  [PASS-LOCAL] /terms-and-conditions excludes Stripe (Razorpay only)');
  // Prepaid flat prices: Terms and Refund render PREPAID_PRICE_SUMMARY (built from PLAN_PRICING)
  // with the exact flat prices and durations, and no legacy, first-month or recurring billing copy.
  const EXPECTED_PRICE_LINES = [
    "Weekly: ₹499 for 7 days",
    "Monthly: ₹799 for 30 days",
    "Quarterly: ₹1,799 for 90 days",
  ];
  assert.strictEqual(
    PREPAID_PRICE_SUMMARY,
    EXPECTED_PRICE_LINES.join(", "),
    "PREPAID_PRICE_SUMMARY must be exactly Weekly 499 / 7 days, Monthly 799 / 30 days, Quarterly 1799 / 90 days"
  );
  for (const [route, html] of [["/terms-and-conditions", termsHtml], ["/refund-policy", refundHtml]] as const) {
    assert.ok(html.includes(PREPAID_PRICE_SUMMARY), `${route} must render PREPAID_PRICE_SUMMARY`);
    for (const line of EXPECTED_PRICE_LINES) {
      assert.ok(html.includes(line), `${route} must contain "${line}"`);
    }
    console.log(`  [PASS-LOCAL] ${route} renders PREPAID_PRICE_SUMMARY: "${PREPAID_PRICE_SUMMARY}"`);

    const text = html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
    assert.ok(!text.includes("₹399") && !text.includes("2,199"), `${route} must NOT contain old weekly ₹399 or old quarterly ₹2,199`);
    assert.ok(!/first[\s-]+month/i.test(text), `${route} must NOT contain "first month" pricing copy`);
    // All three plans renew (owner, 30 Dec 2026). The pages state each plan's renewal with its own cap, and the
    // "prepaid, does not renew" sentence that used to be the whole story must be gone - so a half-migration cannot
    // leave one plan renewing in the copy and another described as one-time.
    for (const renewal of [
      /499[^.]{0,40}every week[^.]{0,40}52 cycles/i,
      /799[^.]{0,40}every month[^.]{0,40}12 cycles/i,
      /1,799[^.]{0,40}every 3 months[^.]{0,40}4 cycles/i,
    ]) {
      assert.ok(renewal.test(text), `${route} must state the renewal ${renewal} (price, period and cap)`);
    }
    assert.ok(!/do not renew automatically/i.test(text), `${route} must no longer say any plan does not renew`);
    assert.ok(text.includes("799"), `${route} must mention flat 799 price`);
    assert.ok(/cancel/i.test(text), `${route} must explain how to cancel`);
    assert.ok(!/reminder/i.test(text), `${route} must NOT promise email renewal reminders without a real sender`);
    console.log(`  [PASS-LOCAL] ${route} has no old 399/2,199, no "first month", renders 799 one-time pricing, all three renewals stated, and excludes false reminders`);
  }

  // Plan prices are final and rendered from the central config (PREPAID_PRICE_SUMMARY in src/config/plans.ts).
  assert.ok(
    termsHtml.includes(PREPAID_PRICE_SUMMARY),
    "/terms-and-conditions must show plan prices only via PREPAID_PRICE_SUMMARY from src/config/plans.ts"
  );
  // Old plan prices and add-on-only prices must never appear on Terms.
  for (const stalePrice of ["₹692", "₹1,499", "₹3,999", "₹399", "₹2,199", "₹149", "₹699"]) {
    assert.ok(!termsHtml.includes(stalePrice), `/terms-and-conditions must NOT contain stale or add-on price "${stalePrice}"`);
  }
  console.log('  [PASS-LOCAL] /terms-and-conditions shows plan prices from PREPAID_PRICE_SUMMARY and no stale INR amounts');

  // 3. /privacy-policy Key Phrases (Google Doc Tab 2)
  console.log("\n3. Verifying /privacy-policy key phrases (Google Doc Tab 2)...");
  const privacyPhrases = [
    "Privacy Policy",
    "Olive Ridley Media Private Limited",
    "1. Information We Collect",
    "2. Legal Basis and How We Use Your Data",
    "Razorpay Software Private Limited",
    "3. How Our AI Features Process Your Resume Data",
    "Groq, Inc.",
    "4. Data Sharing and Service Providers",
    "5. Your Privacy Rights and How to Exercise Them",
    "Digital Personal Data Protection (DPDP) Act",
    "support@careermonke.com",
    "6. Data Retention",
    "7. Security Practices",
    "8. Grievance Officer",
    "Binit Kumar",
    "9. Cookies and Tracking Mechanisms",
  ];
  for (const phrase of privacyPhrases) {
    assert.ok(privacyHtml.includes(phrase), `/privacy-policy must contain "${phrase}"`);
    console.log(`  [PASS-LOCAL] /privacy-policy contains: "${phrase}"`);
  }
  for (const banned of ["Stripe", "GDPR Compliance", "CCPA Compliance", "absolute right to be forgotten"]) {
    assert.ok(!privacyHtml.includes(banned), `/privacy-policy must NOT contain "${banned}"`);
  }
  console.log('  [PASS-LOCAL] /privacy-policy excludes Stripe and blanket GDPR/CCPA/"absolute erasure" claims');

  // 4. /contact Key Details (Google Doc Tab 3)
  console.log("\n4. Verifying /contact key details (Google Doc Tab 3)...");
  const contactPhrases = [
    "Contact Us",
    "Brand Platform",
    "Career Monke",
    "Corporate Legal Entity",
    "Olive Ridley Media Private Limited",
    "Registered Office:",
    "Flat No. 712, 7th Floor, Block C-2, Balaji Complex, Jharpada, Bhubaneswar, Khordha, Odisha 751006, India",
    "Support Email:",
    "support@careermonke.com",
    "Grievance Officer",
    "Binit Kumar",
    "+91-9124618200",
    "5-7 working days",
  ];
  for (const phrase of contactPhrases) {
    assert.ok(contactHtml.includes(phrase), `/contact must contain "${phrase}"`);
    console.log(`  [PASS-LOCAL] /contact contains: "${phrase}"`);
  }

  // The page must not promise an AI capability the product does not have: the owner struck "AI tools" from this
  // blurb on 29 Dec 2026. A positive phrase list cannot catch a re-added word, so assert the absence separately.
  assert.ok(!contactHtml.includes("AI tools"), '/contact must not promise "AI tools" (removed 29 Dec 2026)');
  console.log('  [PASS-LOCAL] /contact does not promise "AI tools"');

  // 5. /refund-policy Key Phrases
  console.log("\n5. Verifying /refund-policy key phrases...");
  const refundPhrases = [
    "Cancellation &amp; Refund Policy",
    "subscription plans that renew automatically for a fixed number of cycles",
    "all sales are final",
    "when offered, are valid for 60 days from purchase",
    "duplicate or failed-but-debited payment",
    "5-7 business days",
    "5-7 working days",
    "support@careermonke.com",
    "order id",
    "Olive Ridley Media Private Limited",
  ];
  for (const phrase of refundPhrases) {
    assert.ok(refundHtml.includes(phrase), `/refund-policy must contain "${phrase}"`);
    console.log(`  [PASS-LOCAL] /refund-policy contains: "${phrase}"`);
  }

  // 7. Footer Legal Links and Corporate Legal Line
  console.log("\n7. Verifying Footer legal links and corporate legal line...");
  const footerContent = fs.readFileSync(path.resolve(__dirname, "../src/components/Footer.tsx"), "utf8");
  assert.ok(footerContent.includes('href="/refund-policy"'), "Footer must link to /refund-policy");
  assert.ok(footerContent.includes('href="/contact"'), "Footer must link to /contact");
  assert.ok(!footerContent.includes('href="/shipping-and-delivery"'), "Footer must NOT link to /shipping-and-delivery (digital SaaS, no physical shipping)");
  assert.ok(
    footerContent.includes("© 2026 Olive Ridley Media Private Limited. All rights reserved."),
    "Footer legal line must feature exact line '© 2026 Olive Ridley Media Private Limited. All rights reserved.'"
  );
  assert.ok(
    !footerContent.includes("Career Monke Inc. All rights reserved.") &&
    !footerContent.includes("CareerMonke Inc. All rights reserved."),
    "Footer legal line must NOT feature either spelling of the false Inc. company line"
  );
  console.log("  [PASS-LOCAL] Footer contains links to /refund-policy and /contact, and excludes /shipping-and-delivery");
  console.log("  [PASS-LOCAL] Footer legal line features Olive Ridley Media Private Limited");

  // 8. Sitemap Verification
  console.log("\n8. Verifying sitemap entries...");
  const sitemapEntries = sitemap();
  const sitemapUrls = sitemapEntries.map((e) => e.url);
  assert.ok(sitemapUrls.some((u) => u.endsWith("/refund-policy")), "Sitemap must contain /refund-policy");
  assert.ok(sitemapUrls.some((u) => u.endsWith("/contact")), "Sitemap must contain /contact");
  assert.ok(!sitemapUrls.some((u) => u.endsWith("/shipping-and-delivery")), "Sitemap must NOT contain /shipping-and-delivery (digital SaaS, no physical shipping)");
  console.log("  [PASS-LOCAL] Sitemap contains the policy routes and excludes /shipping-and-delivery");

  console.log("\n================================================================================");
  console.log("ALL 4 POLICY PAGES & LEGAL COMPLIANCE TESTS PASSED [PASS-LOCAL]");
  console.log("================================================================================\n");
}

main().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
