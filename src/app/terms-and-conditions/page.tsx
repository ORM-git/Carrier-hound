import React from "react";
import Link from "next/link";
import GuideHeader from "@/components/GuideHeader";
import { BreadcrumbJsonLd } from "@/components/seo/BreadcrumbJsonLd";
import { PREPAID_PRICE_SUMMARY } from "@/config/plans";

export const metadata = {
 title: "Terms and Conditions | Career Monke",
 description: "Terms and conditions of service for Career Monke job discovery and AI resume tailoring platform.",
 alternates: {
 canonical: "https://careermonke.com/terms-and-conditions",
 },
};

export default function TermsPage() {
 return (
 
 
 
 
 
 
 Terms and Conditions
 
 Last updated: November 10, 2026 

 
 Welcome to Career Monke. These Terms and Conditions ("Terms") constitute a legally binding agreement made between you, whether personally or on behalf of an entity ("you", "user", "subscriber"), and Olive Ridley Media Private Limited ("the Company", "we", "us", or "our"), concerning your access to and use of the Career Monke website and platform tools.
 

 
 By accessing the site or purchasing a subscription, you agree that you have read, understood, and agreed to be bound by all of these Terms. If you do not agree with all of these Terms, you are explicitly prohibited from using the site and must discontinue use immediately.
 

 1. Services Provided 
 
 Career Monke is a job discovery and career tools platform. Job listings on Career Monke are collected, organized, and kept current from publicly available company career pages and official job postings. On top of this listing database we provide:
 
 
 
 Personalized job matching: your profile and preferences are matched and ranked against the full listing database, including curated Top 10 matches and match explanations.
 
 
 AI resume tools: resume parsing, match scoring against a specific job description, and AI-tailored resume generation.
 
 
 AI cover letters: per-job cover letter generation grounded in your resume and the job description.
 
 
 Search, alerts, and tracking: filtered job search, saved jobs, application tracking, and email digests of new matches.
 
 
 
 AI-generated outputs are algorithmic suggestions to assist your own applications. Career Monke does not guarantee interviews, employment, or hiring outcomes, and is not a recruitment agency or an employer.
 

 2. Eligibility and User Accounts 
 
 
 To use our services, you must create a member account. You agree to provide accurate, current, and complete information during registration.
 
 
 You are responsible for safeguarding your account login credentials. Sharing accounts, premium access keys, or extracting data for redistribution is strictly prohibited and will result in immediate termination without a refund.
 
 

 3. Plans, Pricing, and Add-ons 
 
 
 Subscription plans: 
 
 
 Weekly: 7 days of premium access, including 15 resume + 15 cover letter sets per week (15 AI resume tailorings and 15 AI cover letters per 7-day period).
 
 
 Monthly: 30 days of premium access, including 60 resume + 60 cover letter sets per 30-day period (60 AI resume tailorings and 60 AI cover letters per 30-day period).
 
 
 Quarterly: 90 days of premium access, including 60 resume + 60 cover letter sets per 30-day period (60 AI resume tailorings and 60 AI cover letters per 30-day period).
 
 
 
 
 Current prices are shown on the{" "}
 
 Pricing page
 
 . Payments will open soon; once enabled, prices are confirmed at checkout before you pay.
 
 
 One AI generation set is consumed when you run the AI resume tailoring or AI cover letter features, subject to a fair-use limit of 30 generations per day on every plan.
 
 
 Add-on packs: additional generation sets can only be added for additional usage on an active subscription; add-on sets are used only after your plan quota is exhausted and expire together with the subscription.
 
 
 Plans and renewal: Weekly and Quarterly plans are prepaid for a fixed period and do not renew automatically. Plan prices: {PREPAID_PRICE_SUMMARY}.
 
 
 Payment gateway: Payments will open soon. When active, all transactions are processed in Indian Rupees (INR) through Razorpay, supporting UPI, NetBanking, and cards. We do not collect or store your complete card numbers, UPI PINs, or netbanking credentials.
 
 
 Price changes: we reserve the right to modify subscription fees upon providing at least 30 days of advance notice to active subscribers via email.
 
 
 Refunds: all sales are final, governed exclusively by our separate{" "}
 
 Cancellation & Refund Policy
 
 , which is incorporated into these Terms by reference.
 
 

 4. Cancellation, Renewal, and Access After Cancellation 
 
 
 Prepaid plans (Weekly, Quarterly) do not renew automatically. Your plan expires at the end of its paid period and your account returns to the free tier unless you choose to buy again.
 
 
 If you stop using the service before the period ends, you keep premium access until the end of the period you already paid for. We do not provide refunds or credits for unused time or unused generation sets, except the limited payment-failure cases described in the{" "}
 
 Cancellation & Refund Policy
 
 .
 
 
 You may delete your account at any time from your account settings or by contacting{" "}
 
 support@careermonke.com
 
 . Account data is deleted after a 30-day period following account closure as described in our{" "}
 
 Privacy Policy
 
 .
 
 

 5. Intellectual Property & Acceptable Use 
 
 
 All software, content, designs, text, and AI model architectures on Career Monke are the exclusive intellectual property of Olive Ridley Media Private Limited.
 
 
 You are granted a limited, non-transferable, revocable license to access the platform for individual, personal career discovery. You may not use automated scripts, bots, or extraction tools to extract our job feeds or abuse our AI token allocations.
 
 

 6. Limitation of Liability & Disclaimer 
 
 
 Career Monke does not guarantee employment, interviews, or hiring placement. We aggregate publicly available corporate job listings and provide AI-generated optimization recommendations based on algorithmic feedback.
 
 
 The services are provided on an "as-is" and "as-available" basis. In no event shall Olive Ridley Media Private Limited be liable for any direct, indirect, incidental, or consequential damages arising out of your platform usage.
 
 

 7. Governing Law and Jurisdiction 
 
 These Terms shall be governed by and construed in accordance with the laws of India. Any legal actions or disputes arising out of these terms shall be subject to the exclusive jurisdiction of the courts located in Bhubaneswar, India.
 
 
 
 
 );
}

