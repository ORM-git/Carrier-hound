import React from "react";
import Link from "next/link";
import GuideHeader from "@/components/GuideHeader";
import { BreadcrumbJsonLd } from "@/components/seo/BreadcrumbJsonLd";
import { PREPAID_PRICE_SUMMARY } from "@/config/plans";

export const metadata = {
  title: "Cancellation & Refund Policy | Career Monke",
  description: "Cancellation and refund policy for Career Monke prepaid subscription plans and add-on credit packs.",
  alternates: {
    canonical: "https://careermonke.com/refund-policy",
  },
};

export default function RefundPolicyPage() {
  return (
    <div className="min-h-screen bg-white text-[#09090B] flex flex-col font-sans">
      <GuideHeader />
      <main id="main-content" className="flex-1 py-16 px-6">
        <div className="max-w-[680px] mx-auto text-sm leading-relaxed text-[#4B5563] space-y-4">
          <BreadcrumbJsonLd trail={[{ name: "Home", path: "/" }, { name: "Refund Policy", path: "/refund-policy" }]} />
          <h1 className="text-2xl sm:text-3xl font-bold text-[#09090B] tracking-tight">
            Cancellation &amp; Refund Policy
          </h1>
        <p className="text-xs text-gray-500 font-mono">Last updated: November 6, 2026</p>

        <p className="mb-2">
          Career Monke is operated by Olive Ridley Media Private Limited. All purchases are prepaid fixed-duration plans and add-on packs. As digital services, all sales are final. Only a duplicate or failed-but-debited payment is reviewed and refunded to the original payment method within 5-7 business days.
        </p>

        <p className="mb-2">
          Career Monke offers prepaid plans: {PREPAID_PRICE_SUMMARY}.
        </p>

        <h2 className="text-base font-semibold text-[#09090B] mt-6 mb-2">1. Automatic Subscription Renewals</h2>
        <p className="mb-2">
          CareerMonke operates on a recurring subscription model. By purchasing a Weekly, Monthly, or Quarterly plan, you authorize Olive Ridley Media Private Limited (via our payment gateway partners, Razorpay and Stripe) to automatically debit the applicable subscription fee at the start of each billing cycle until you cancel.
        </p>

        <h2 className="text-base font-semibold text-[#09090B] mt-6 mb-2">2. How to Cancel Your Subscription</h2>
        <ul className="list-disc pl-5 space-y-2 mb-2">
          <li>You may cancel your auto-renewal mandate at any time with zero cancellation fees.</li>
          <li>To stop future charges, cancel directly inside your Account Dashboard → Billing or send an email from your registered email address to support@careermonke.com at least 24 hours prior to your scheduled renewal date.</li>
          <li>Upon cancellation, your subscription will not renew, and your account will retain full access to paid features until the end of your current active billing period.</li>
        </ul>

        <h2 className="text-base font-semibold text-[#09090B] mt-6 mb-2">3. No Refunds for Mid-Cycle Cancellations</h2>
        <p className="mb-2">
          All subscription charges are final once processed. Olive Ridley Media Private Limited does not issue full or prorated refunds for partial billing periods or unused days after a renewal has been billed. Duplicate or erroneous technical charges will be refunded to your original payment method within 5 to 7 business days.
        </p>

        <h2 className="text-base font-semibold text-[#09090B] mt-6 mb-2">4. Cancellation and Access After Cancellation</h2>
        <ul className="list-disc pl-5 space-y-2 mb-2">
          <li>
            If you decide to stop using Career Monke before your paid period ends, you keep full premium access until the end of the period you already paid for. We do not provide prorated or partial-month refunds.
          </li>
          <li>
            When a plan period ends, premium features and remaining plan quotas expire automatically. Your account, profile, resumes, and saved jobs stay available on the free tier.
          </li>
          <li>
            Add-on packs, when offered, are valid for 60 days from purchase and expire automatically after that, whether or not the sets are used.
          </li>
          <li>
            You may also delete your account entirely at any time from your account settings; deletion removes your personal data as described in our{" "}
            <Link href="/privacy-policy" className="text-blue-600 underline underline-offset-2 hover:text-blue-800 transition-colors">
              Privacy Policy
            </Link>
            .
          </li>
        </ul>

        <h2 className="text-base font-semibold text-[#09090B] mt-6 mb-2">5. Digital Services &amp; All Sales Final</h2>
        <p className="mb-2">
          Career Monke provides instant digital access to job discovery tools and AI generation credits. Because our products are digital services delivered immediately, all sales are final once access or credits are granted. We do not provide refunds or credits for unused time, unused generation sets, or expired add-on packs.
        </p>

        <h2 className="text-base font-semibold text-[#09090B] mt-6 mb-2">6. Exceptions: Duplicate or Failed-But-Debited Payments</h2>
        <p className="mb-2">
          We maintain a strict no refunds policy; only a duplicate or failed-but-debited payment is reviewed and refunded to the original payment method within 5-7 business days:
        </p>
        <ul className="list-disc pl-5 space-y-2 mb-2">
          <li>
            <strong>Duplicate Payment:</strong> Multiple debits occurred for the same order due to a network glitch or checkout timeout.
          </li>
          <li>
            <strong>Failed-But-Debited Payment:</strong> Your bank account or card was debited, but the payment failed to confirm on our platform and access or credits were not activated.
          </li>
        </ul>

        <h2 className="text-base font-semibold text-[#09090B] mt-6 mb-2">7. Review and Refund Timeline</h2>
        <p className="mb-2">
          Any eligible duplicate or failed-but-debited payment exception is reviewed and refunded to the original payment method within 5-7 business days following verification by our billing support team and payment gateway.
        </p>

        <h2 className="text-base font-semibold text-[#09090B] mt-6 mb-2">8. How to Request a Review</h2>
        <p className="mb-2">
          To request a review for an eligible duplicate or failed-but-debited payment, or to ask about cancelling your account, please contact our support team at{" "}
          <a
            href="mailto:support@careermonke.com"
            className="text-blue-600 underline underline-offset-2 hover:text-blue-800 transition-colors"
          >
            support@careermonke.com
          </a>{" "}
          with your order id and registered account email address. We respond within 5-7 working days.
        </p>
        </div>
      </main>
    </div>
  );
}
