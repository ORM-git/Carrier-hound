import React from "react";
import Link from "next/link";
import { Search, BookmarkCheck, ExternalLink, ArrowRight, Mail } from "lucide-react";
import GuideHeader from "@/components/GuideHeader";
import Footer from "@/components/Footer";
import { BreadcrumbJsonLd } from "@/components/seo/BreadcrumbJsonLd";

export const metadata = {
  title: "About Us | Career Monke",
  description:
    "Career Monke is a job discovery site from Olive Ridley Media: remote and worldwide roles collected directly from company career pages, with a direct link to the employer's own posting.",
  alternates: {
    canonical: "https://careermonke.com/about",
  },
};

const WHAT_YOU_CAN_DO = [
  {
    icon: Search,
    title: "Find jobs",
    body: "Search remote and worldwide roles collected from employer career pages. Filter by role, location and job type.",
  },
  {
    icon: BookmarkCheck,
    title: "Save what fits",
    body: "Keep a shortlist of the roles you want to come back to, so a good listing does not get lost in a browser tab.",
  },
  {
    icon: ExternalLink,
    title: "Apply on the employer's site",
    body: "Every listing links to the original posting, so your application goes straight to the company.",
  },
];

export default function AboutUsPage() {
  return (
    <div className="min-h-screen bg-white text-[#09090B] flex flex-col font-sans">
      <GuideHeader minimal />

      <main id="main-content" className="flex-1">
        <BreadcrumbJsonLd
          trail={[
            { name: "Home", path: "/" },
            { name: "About Us", path: "/about" },
          ]}
        />

        {/* Hero */}
        <section className="border-b border-[#E2E8F0] bg-[#F8F9FA]">
          <div className="mx-auto max-w-5xl px-6 py-14 sm:py-20">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#0082FF]">
              About
            </p>
            <h1 className="mt-3 text-3xl font-bold tracking-tight text-[#09090B] sm:text-4xl">
              About Career Monke
            </h1>
            <p className="mt-4 max-w-2xl text-base leading-relaxed text-[#4B5563] sm:text-lg">
              Career Monke is a job discovery site run by a small team at Olive Ridley Media
              Private Limited. We collect open roles straight from company career pages, so you
              can find jobs that never reach the big boards, in one place.
            </p>
          </div>
        </section>

        {/* What you can do here */}
        <section aria-labelledby="what-you-can-do" className="mx-auto max-w-5xl px-6 py-14 sm:py-16">
          <h2
            id="what-you-can-do"
            className="text-xl font-semibold tracking-tight text-[#09090B] sm:text-2xl"
          >
            What you can do here
          </h2>
          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            {WHAT_YOU_CAN_DO.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="rounded-2xl border border-[#E2E8F0] bg-white p-5 sm:p-6"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#EFF6FF] text-[#0082FF]">
                    <Icon size={20} aria-hidden="true" />
                  </span>
                  <h3 className="mt-4 text-sm font-semibold text-[#09090B]">{item.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#4B5563]">{item.body}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* How it works */}
        <section aria-labelledby="how-it-works" className="border-y border-[#E2E8F0] bg-[#F8F9FA]">
          <div className="mx-auto max-w-5xl px-6 py-14 sm:py-16">
            <h2
              id="how-it-works"
              className="text-xl font-semibold tracking-tight text-[#09090B] sm:text-2xl"
            >
              How Career Monke works
            </h2>
            <div className="mt-6 grid gap-8 sm:grid-cols-2">
              <div>
                <h3 className="text-sm font-semibold text-[#09090B]">Where the jobs come from</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-[#4B5563]">
                  We read company career pages and applicant tracking systems directly, then keep
                  the list current: closed roles come off, and every link points at the
                  employer&apos;s own posting.
                </p>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#09090B]">What we do not do</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-[#4B5563]">
                  We do not write your applications for you, and we do not sell your data. We find
                  the openings and get you to the employer faster.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Contact */}
        <section aria-labelledby="contact" className="mx-auto max-w-5xl px-6 py-14 sm:py-16">
          <div className="flex flex-col gap-5 rounded-2xl border border-[#D6E6FF] bg-[#F5F9FF] p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
            <div>
              <h2 id="contact" className="text-base font-semibold text-[#09090B]">
                Contact
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-[#4B5563]">
                Questions or feedback? Email us at{" "}
                <a
                  href="mailto:support@careermonke.com"
                  className="font-medium text-[#0082FF] underline underline-offset-2 hover:text-[#0060C0]"
                >
                  support@careermonke.com
                </a>
                .
              </p>
            </div>
            <Link
              href="/contact"
              className="inline-flex items-center gap-2 rounded-xl bg-[#0082FF] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#0060C0]"
            >
              <Mail size={16} aria-hidden="true" />
              Contact page
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}
