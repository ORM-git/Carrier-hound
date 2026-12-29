"use client";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import BrandIcon from "./BrandIcon";
import { getAuthUser, signOutUser } from "@/lib/auth/session";
import { getProAccessStatus } from "@/lib/billing/subscription";
import type { User } from "@supabase/supabase-js";
import {
  Briefcase,
  CheckSquare,
  ChevronDown,
  Globe,
  Settings,
  Bell,
  CreditCard,
  LogOut,
} from "lucide-react";

export default function GuideHeader({ minimal = false }: { minimal?: boolean } = {}) {
  const pathname = usePathname();
  const router = useRouter();

  const [user, setUser] = useState<User | null>(null);
  const [exploreOpen, setExploreOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);

  const exploreRef = useRef<HTMLDivElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);


  useEffect(() => {
    const checkAuth = () => {
      getAuthUser().then((u) => setUser(u));
    };
    checkAuth();

    const handleAuthChange = () => checkAuth();
    window.addEventListener("careermonke_auth_updated", handleAuthChange);
    return () => {
      window.removeEventListener("careermonke_auth_updated", handleAuthChange);
    };
  }, []);

  // Close dropdowns on outside click
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (exploreRef.current && !exploreRef.current.contains(e.target as Node)) {
        setExploreOpen(false);
      }
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) {
        setAccountOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setExploreOpen(false);
        setAccountOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  const [isPro, setIsPro] = useState(false);

  useEffect(() => {
    getProAccessStatus().then((res) => setIsPro(res.isPro));
    const handleSubUpdate = () => {
      getProAccessStatus().then((res) => setIsPro(res.isPro));
    };
    window.addEventListener("careermonke_pro_updated", handleSubUpdate);
    window.addEventListener("careermonke_auth_updated", handleSubUpdate);
    return () => {
      window.removeEventListener("careermonke_pro_updated", handleSubUpdate);
      window.removeEventListener("careermonke_auth_updated", handleSubUpdate);
    };
  }, [user]);

  const handleSignOut = async () => {
    await signOutUser();
    setUser(null);
    setAccountOpen(false);
    router.push("/");
  };

  const userInitials = user?.email ? user.email.slice(0, 2).toUpperCase() : "CM";

  const isJobsActive = pathname === "/jobs" || Boolean(pathname?.startsWith("/job-search"));
  const isPricingActive = pathname === "/pricing";
  const isRadarActive = pathname === "/radar";
  const isApplicationsActive = pathname === "/applications" || pathname === "/tracker";

  const navLinkClass = (active: boolean) =>
    `relative h-16 inline-flex items-center px-3 text-[14px] transition-colors duration-200 ${
      active
        ? "font-bold text-[#0F172A] after:absolute after:bottom-0 after:left-3 after:right-3 after:h-[2px] after:bg-[#0F172A]"
        : "font-medium text-[#475569] hover:text-[#0F172A]"
    }`;

  const dropdownItemClass =
    "flex items-center gap-2.5 px-3 min-h-[40px] rounded-lg text-[14px] font-medium text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A] transition-colors duration-200";

  return (
    <>
      <header className="sticky top-0 z-40 bg-white border-b border-[#E2E8F0] h-16 w-full">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-full flex items-center justify-between gap-2 sm:gap-4">
          {/* Left: Brand Logo */}
          <Link
            href="/"
            aria-label="Career Monke Home"
            className="flex items-center shrink-0 min-h-[44px] rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
          >
            {/* Main, 29 Dec 2026: at 390 a guest's row was 402 wide - "Get started" sat 12px past the viewport and
                Chrome shrink-to-fit scaled the whole page down to hide it. 360 is the width that matters here, so the
                wordmark takes the smaller size below sm and returns to 36px from sm up. */}
            <BrandIcon variant="full" width={36} height={44} className="h-8 w-auto sm:h-9" priority />
          </Link>

          {/* Centre / Left Nav Links: Desktop */}
          {!minimal && (user ? (
            /* Logged-In User Nav */
            <nav aria-label="Primary" className="hidden lg:flex flex-1 items-center justify-center gap-1 h-full">
              <Link href="/jobs" prefetch={false} className={navLinkClass(isJobsActive)}>
                Jobs
              </Link>
              <Link href="/applications" prefetch={false} className={navLinkClass(isApplicationsActive)}>
                Applications
              </Link>
              <Link href="/pricing" prefetch={false} className={navLinkClass(isPricingActive)}>
                Pricing
              </Link>

              {/* Explore Dropdown */}
              <div className="relative h-16 inline-flex items-center" ref={exploreRef}>
                <button
                  type="button"
                  onClick={() => setExploreOpen(!exploreOpen)}
                  aria-expanded={exploreOpen}
                  aria-haspopup="true"
                  className="flex items-center gap-1 px-3 text-[14px] font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer transition-colors duration-200"
                >
                  <span>Explore</span>
                  <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${exploreOpen ? "rotate-180" : ""}`} />
                </button>
                {exploreOpen && (
                  <div className="absolute left-0 top-14 w-52 bg-white border border-[#E2E8F0] rounded-[16px] shadow-lg p-1.5 z-50">
                    <Link
                      href="/radar"
                      prefetch={false}
                      onClick={() => setExploreOpen(false)}
                      className={dropdownItemClass}
                    >
                      <Globe className="w-4 h-4 text-[#2563EB]" />
                      <span>3D Job Radar</span>
                    </Link>
                  </div>
                )}
              </div>
            </nav>
          ) : (
            /* Public Guest Nav */
            <nav aria-label="Primary" className="hidden lg:flex flex-1 items-center justify-start ml-6 gap-1 h-full">
              <Link href="/jobs" prefetch={false} className={navLinkClass(isJobsActive)}>
                Jobs
              </Link>
              <Link href="/pricing" prefetch={false} className={navLinkClass(isPricingActive)}>
                Pricing
              </Link>
              {/* /radar is a protected route: a guest who followed it was bounced to /login, so the guest nav
                  does not offer it. Signed-in readers keep their Radar link below. */}
            </nav>
          ))}

          {/* Right Action Buttons */}
          {/* Owner, 29 Dec 2026: "Uper jo nav bar he usko hata doo bas logo rakho and wo profile rakho", then "Han sare
              pages me karo". This cluster used to be `hidden lg:flex`, so on a phone the bar carried a logo and a
              hamburger and nothing else. It is visible at every width now, because the hamburger and its drawer are
              gone: the account control IS the phone's way into the app, and for a guest these two pills are the way in.
              The order mattered - this was made reachable before the hamburger was deleted, so there is no state where
              a phone bar has nothing to press. */}
          <div className="flex items-center gap-2 shrink-0">
            {user ? (
              /* User Account Dropdown */
              <div className="relative" ref={accountRef}>
                <button
                  type="button"
                  onClick={() => setAccountOpen(!accountOpen)}
                  aria-expanded={accountOpen}
                  aria-haspopup="true"
                  aria-label="Account menu"
                  className="flex items-center gap-2 pl-1 pr-2.5 h-10 rounded-full border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] transition-colors duration-200 cursor-pointer shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                >
                  <div className="w-8 h-8 rounded-full bg-[#2563EB] text-white font-bold text-xs flex items-center justify-center" data-ph-mask="">
                    {userInitials}
                  </div>
                  {/* Below lg the bar is logo + this button at 390, so the pill and the chevron come out and the
                      avatar carries it alone. The plan is still named in the dropdown itself. */}
                  {isPro && (
                    <span className="hidden lg:inline text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-[#DCFCE7] text-[#16A34A]">
                      Pro
                    </span>
                  )}
                  <ChevronDown className="hidden lg:block w-3.5 h-3.5 text-[#475569]" />
                </button>

                {accountOpen && (
                  <div className="absolute right-0 mt-2 w-60 bg-white border border-[#E2E8F0] rounded-[16px] shadow-lg p-2 z-50 divide-y divide-[#E2E8F0]">
                    <div className="px-3 py-2" data-ph-mask="">
                      <p className="text-[11px] text-[#94A3B8] uppercase font-bold tracking-wider">Signed in as</p>
                      <p className="text-sm font-semibold text-[#0F172A] truncate">{user.email}</p>
                    </div>

                    {/* Owner, 29 Dec 2026, and main's amendment: the drawer was the signed-in phone reader's only way
                        back into the app, and the drawer is gone. These four live here so removing it strands nobody -
                        the same links, one tap from the avatar, on every page that renders this header. Radar is
                        signed-in only, exactly as the old drawer had it: /radar is a protected route. */}
                    <div className="py-1">
                      <Link href="/jobs" prefetch={false} onClick={() => setAccountOpen(false)} className={dropdownItemClass}>
                        <Briefcase className="w-4 h-4" />
                        <span>Jobs</span>
                      </Link>
                      <Link href="/applications" prefetch={false} onClick={() => setAccountOpen(false)} className={dropdownItemClass}>
                        <CheckSquare className="w-4 h-4" />
                        <span>Applications</span>
                      </Link>
                      <Link href="/pricing" prefetch={false} onClick={() => setAccountOpen(false)} className={dropdownItemClass}>
                        <CreditCard className="w-4 h-4" />
                        <span>Pricing</span>
                      </Link>
                      <Link href="/radar" prefetch={false} onClick={() => setAccountOpen(false)} className={dropdownItemClass}>
                        <Globe className="w-4 h-4" />
                        <span>3D Job Radar</span>
                      </Link>
                    </div>

                    <div className="py-1">
                      <Link
                        href="/settings?tab=preferences"
                        onClick={() => setAccountOpen(false)}
                        className={dropdownItemClass}
                      >
                        <Settings className="w-4 h-4" />
                        <span>Preferences</span>
                      </Link>
                      <Link
                        href="/settings?tab=notifications"
                        onClick={() => setAccountOpen(false)}
                        className={dropdownItemClass}
                      >
                        <Bell className="w-4 h-4" />
                        <span>Notifications</span>
                      </Link>
                      <Link
                        href="/settings?tab=billing"
                        onClick={() => setAccountOpen(false)}
                        className={dropdownItemClass}
                      >
                        <CreditCard className="w-4 h-4" />
                        <span>Billing</span>
                      </Link>
                    </div>

                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={handleSignOut}
                        className="w-full flex items-center gap-2.5 px-3 min-h-[40px] rounded-lg text-sm font-semibold text-[#DC2626] hover:bg-[#FEE2E2] text-left cursor-pointer transition-colors duration-200"
                      >
                        <LogOut className="w-4 h-4" />
                        <span>Sign Out</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* Public Guest Actions: "Log in" as ghost pill, "Get started" as primary blue pill */
              <>
                <Link prefetch={false}
                  href="/login"
                  /* Below sm the two pills give up their padding and a point of type size rather than a control: the
                     row still has to hold both of them plus the wordmark at 360. Tap height stays 44. */
                  className="inline-flex items-center justify-center h-10 px-3 sm:px-4 rounded-full text-[13px] sm:text-[14px] font-medium text-[#0F172A] hover:bg-[#F1F5F9] transition-all duration-200 min-h-[44px] sm:min-h-[40px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                >
                  Log in
                </Link>
                <Link prefetch={false}
                  href="/signup?next=%2Fjobs"
                  className="inline-flex items-center justify-center h-10 px-3 sm:px-5 rounded-full text-[13px] sm:text-[14px] font-medium bg-[#2563EB] text-white hover:bg-[#1D4ED8] active:bg-[#1E40AF] transition-all duration-200 min-h-[44px] sm:min-h-[40px] shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] focus-visible:ring-offset-1"
                >
                  Get started
                </Link>
              </>
            )}
          </div>

        </div>
      </header>

    </>
  );
}
