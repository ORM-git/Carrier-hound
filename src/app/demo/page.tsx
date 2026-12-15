"use client";

/**
 * /demo used to be the guest demo funnel's public address.
 *
 * Owner, 15 Dec, verbatim: "View jobs ke baad sign up ke baad onboarding and resume upload then demo then pricing
 * page". The demo belongs after sign-up, onboarding and the resume upload, so there is no guest demo to open here any
 * more. The route is kept as a redirect rather than deleted, because old links and bookmarks point at it: a session
 * goes to /jobs, and a guest is sent there too - middleware turns that into /login?returnTo=/jobs, which is the same
 * door every other guest uses.
 *
 * Since 15 Dec the redirect is answered in middleware, before this page is ever sent (the retired-demo rule in
 * src/middleware.ts): a page that redirects on mount still ships the retired demo, and its persona, five-step tour
 * and sample-profile score badges flash before it leaves. What is left here is the fallback for a host that does not
 * run middleware.
 */

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function DemoRedirectPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/jobs");
  }, [router]);

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
      <p className="text-[14px] text-[#475569]">Taking you to your jobs…</p>
    </div>
  );
}
