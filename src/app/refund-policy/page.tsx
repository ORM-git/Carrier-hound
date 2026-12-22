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
 
 
 
 
 
 
 Cancellation & Refund Policy
 
 Last updated: November 6, 2026 

 
 Career Monke is operated by Olive Ridley Media Private Limited. All purchases are prepaid fixed-duration plans and add-on packs. As digital services, all sales are final. Only a duplicate or failed-but-debited payment is reviewed and refunded to the original payment method within 5-7 business days.
 

 
 1. Plans and Pricing
 
 
 Career Monke offers prepaid plans (Weekly and Quarterly) as one-time, flat amounts: {PREPAID_PRICE_SUMMARY}. For these prepaid plans, there are no recurring charges and access ends when the period expires.
 

 2. Cancellation and Access After Cancellation 
 
 
 If you decide to stop using Career Monke before your paid period ends, you keep full premium access until the end of the period you already paid for. We do not provide prorated or partial-month refunds.
 
 
 When a plan period ends, premium features and remaining plan quotas expire automatically. Your account, profile, resumes, and saved jobs stay available on the free tier.
 
 
 Add-on packs, when offered, are valid for 60 days from purchase and expire automatically after that, whether or not the sets are used.
 
 
 You may also delete your account entirely at any time from your account settings; deletion removes your personal data as described in our{" "}
 
 Privacy Policy
 
 .
 
 

 3. Digital Services & All Sales Final 
 
 Career Monke provides instant digital access to job discovery tools and AI generation credits. Because our products are digital services delivered immediately, all sales are final once access or credits are granted. We do not provide refunds or credits for unused time, unused generation sets, or expired add-on packs.
 

 4. Exceptions: Duplicate or Failed-But-Debited Payments 
 
 We maintain a strict no refunds policy; only a duplicate or failed-but-debited payment is reviewed and refunded to the original payment method within 5-7 business days:
 
 
 
 Duplicate Payment: Multiple debits occurred for the same order due to a network glitch or checkout timeout.
 
 
 Failed-But-Debited Payment: Your bank account or card was debited, but the payment failed to confirm on our platform and access or credits were not activated.
 
 

 5. Review and Refund Timeline 
 
 Any eligible duplicate or failed-but-debited payment exception is reviewed and refunded to the original payment method within 5-7 business days following verification by our billing support team and payment gateway.
 

 6. How to Request a Review 
 
 To request a review for an eligible duplicate or failed-but-debited payment, or to ask about cancelling your account, please contact our support team at{" "}
 
 support@careermonke.com
 {" "}
 with your order id and registered account email address. We respond within 5-7 working days.
 
 
 
 
 );
}

