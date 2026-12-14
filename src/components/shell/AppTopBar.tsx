"use client";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Search, Menu, X, LogOut, Settings, User as UserIcon, ChevronDown } from "lucide-react";
import BrandIcon from "@/components/BrandIcon";
import { NAV_ITEMS, prefetchFor } from "./AppIconRail";
import { signOutUser } from "@/lib/auth/session";
import type { User } from "@supabase/supabase-js";

export interface TopBarTab {
  id: string;
  label: string;
  count?: number | string;
  active: boolean;
  onClick: () => void;
}

interface AppTopBarProps {
  pageLabel: string;
  tabs?: TopBarTab[];
  searchValue?: string;
  onSearchChange?: (val: string) => void;
  searchPlaceholder?: string;
  user?: User | null;
  /** The account's plan. `undefined` means the plan is not known yet (or could not be read): the bar then shows
   * no plan at all rather than claiming Free, and no upgrade CTA. Owner report 11 Dec: a billing read that had not
   * answered, or a session read that timed out, used to paint "Free" and "Upgrade to Pro" on a paying account. */
  isPro?: boolean;
  /** Hides the desktop "Free"/"Pro" plan pill next to the avatar. Default false (shown), so
   * other pages using AppTopBar are unaffected; Jobs passes this true. */
  hidePlanPill?: boolean;
  /** Whether the session read has settled. Default true (a page that knows its user up front). While it is false a
   * null user means "not known yet", not "guest": the bar then shows neither the guest pair nor an avatar, so a
   * signed-in reader never sees "Log in / Get started" painted over their own session and swapped a second later
   * (audit, 13 Dec: that flash was still on screen at 2.1s with the session live). */
  authResolved?: boolean;
  /** Jobs feed only: below sm, the bar becomes one compact hamburger + these tabs row (no page label,
   * search or account controls; those stay in the hamburger drawer). sm and up are unchanged. */
  mobileTabs?: TopBarTab[];
  /** The page below already renders its own <h1>. The bar's page label then stops being a heading,
   *  so the document keeps one h1 per page (it was serving two on /pricing, /settings and /resume). */
  hasOwnPageHeading?: boolean;
}

export default function AppTopBar({
  pageLabel,
  tabs,
  searchValue,
  onSearchChange,
  searchPlaceholder = "Search by title or company",
  user,
  isPro,
  hidePlanPill = false,
  authResolved = true,
  mobileTabs,
  hasOwnPageHeading = false,
}: AppTopBarProps) {
  // Elements replaced by the compact mobile tab row are hidden below sm.
  const mobileHide = mobileTabs ? "hidden sm:flex" : "flex";
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [avatarMenuOpen, setAvatarMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const pathname = usePathname() || "";
  const router = useRouter();
  // Owner order 6 Dec (mobile only): the second row goes away on every page except the Jobs feed, which keeps its
  // hamburger + tabs row exactly as before. Elsewhere the hamburger moves up beside the logo.
  const keepSecondRow = Boolean(mobileTabs) || pathname === "/jobs" || pathname.startsWith("/jobs/");

  // Mobile drawer focus trapping, initial focus, Escape key to close, and body scroll lock
  useEffect(() => {
    if (!drawerOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // Move focus into the drawer upon opening
    const timer = setTimeout(() => {
      if (closeButtonRef.current) {
        closeButtonRef.current.focus();
      } else if (drawerRef.current) {
        const first = drawerRef.current.querySelector<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        first?.focus();
      }
    }, 0);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setDrawerOpen(false);
        menuButtonRef.current?.focus();
        return;
      }

      if (e.key === "Tab") {
        if (!drawerRef.current) return;
        const focusables = Array.from(
          drawerRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => !el.hasAttribute("disabled") && !el.getAttribute("aria-hidden"));

        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];

        if (e.shiftKey) {
          if (document.activeElement === first || !drawerRef.current.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last || !drawerRef.current.contains(document.activeElement)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      clearTimeout(timer);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [drawerOpen]);

  const handleSignOut = async () => {
    await signOutUser();
    setDrawerOpen(false);
    router.push("/");
  };

  // Compute initials and display name
  const userInitial = user?.email
    ? user.email.slice(0, 1).toUpperCase()
    : "U";

  const rawName =
    (user?.user_metadata?.full_name as string) ||
    (user?.user_metadata?.name as string) ||
    (user?.email ? user.email.split("@")[0] : "Candidate");

  // Format display name nicely
  const displayName =
    rawName.charAt(0).toUpperCase() + rawName.slice(1);

  return (
    <>
      {/* Shared mobile brand row (below md, every app screen): horizontal wordmark left, own-profile icon right.
          It sits OUTSIDE the sticky bar so the bar keeps its 56px height and every sticky offset below it
          (filters, detail header) stays as it was; this row scrolls away, the bar below stays. */}
      <div
        data-testid="app-mobile-brand-row"
        className="md:hidden h-12 bg-white border-b border-[#F1F5F9] w-full px-4 flex items-center justify-between gap-3"
      >
        <div className="flex items-center gap-1 min-w-0">
          {!keepSecondRow && (
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
              aria-controls="mobile-nav-drawer"
              data-testid="app-mobile-menu-button"
              className="inline-flex items-center justify-center w-10 h-10 min-h-[44px] min-w-[44px] -ml-2 rounded-full text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
            >
              <Menu className="w-5 h-5" />
            </button>
          )}
          <Link
            href="/"
            aria-label="Career Monke home"
            data-testid="app-mobile-brand"
            className="inline-flex items-center min-h-[44px] shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
          >
            {/* The brand wordmark logo (same asset as the rail and drawer). */}
            <BrandIcon variant="full" height={28} className="h-7 w-auto" priority />
          </Link>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {/* Search on the phone. The desktop box lives in the sticky bar, which on /jobs becomes the compact tabs
              row below md and hides that cluster, so the phone had no way to search (owner, 14 Dec: a title and
              company search box on the feed). It opens the same input the bar uses. */}
          {onSearchChange && (
            <button
              type="button"
              onClick={() => setMobileSearchOpen((v) => !v)}
              aria-label="Search by title or company"
              aria-expanded={mobileSearchOpen}
              data-testid="app-mobile-search-button"
              className="md:hidden inline-flex items-center justify-center w-10 h-10 min-h-[44px] min-w-[44px] rounded-full text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
            >
              <Search className="w-4 h-4" />
            </button>
          )}
          {/* Guests: the Log in / Get started pair lives here, not only in the sticky bar. On /jobs the bar
              becomes the compact tabs row, which hides that cluster below sm and left guests with no way in. */}
          {!user && authResolved && (
            <>
              <Link prefetch={false}
                href="/login"
                data-testid="app-mobile-guest-login"
                className="inline-flex items-center justify-center h-9 px-3 rounded-full text-[13px] font-medium text-[#0F172A] hover:bg-[#F1F5F9] transition-colors min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
              >
                Log in
              </Link>
              <Link prefetch={false}
                href="/signup"
                data-testid="app-mobile-guest-signup"
                className="inline-flex items-center justify-center h-9 px-3.5 rounded-full text-[13px] font-medium bg-[#2563EB] text-white hover:bg-[#1D4ED8] active:bg-[#1E40AF] transition-colors min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] focus-visible:ring-offset-1"
              >
                Get started
              </Link>
            </>
          )}
          {/* /profile sends a signed-out visitor to login with a return to the profile, so the same link serves guests. */}
          <Link
            href="/profile"
            prefetch={prefetchFor("/profile", pathname)}
            aria-label="Open my profile"
            aria-current={pathname === "/profile" ? "page" : undefined}
            data-testid="app-mobile-profile-link"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] min-w-[44px] rounded-full text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
          >
            {user ? (
              <span className="w-8 h-8 rounded-full bg-[#2563EB] text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs">
                {userInitial}
              </span>
            ) : !authResolved ? (
              <span className="w-8 h-8 rounded-full bg-slate-100 animate-pulse" aria-hidden="true" data-testid="app-avatar-pending" />
            ) : (
              <span className="inline-flex items-center justify-center w-10 h-10 rounded-full hover:bg-[#F1F5F9] transition-colors">
                <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="8" r="4" />
                  <path d="M4 20c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" />
                </svg>
              </span>
            )}
          </Link>
          {user && !hidePlanPill && isPro !== undefined && (
            <span data-testid="app-mobile-plan-pill" className="px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[#CBD5E1] text-[#475569] bg-white shadow-none shrink-0">
              {isPro ? "Pro" : "Free"}
            </span>
          )}
        </div>
      </div>
      <header
        data-testid="app-top-bar"
        className={`sticky top-0 z-30 h-14 bg-white border-b border-[#E2E8F0] w-full ${keepSecondRow ? "" : "max-md:hidden"}`}
      >
        <div className="h-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3 sm:gap-4">
          {/* =================================================================== */}
          {/* LEFT: Mobile Hamburger + Page Label + Tabs (on /jobs)               */}
          {/* =================================================================== */}
          <div className={`flex items-center ${mobileTabs ? "gap-1" : "gap-2.5"} sm:gap-4 min-w-0 flex-1 sm:flex-initial`}>
            {/* Mobile Hamburger Button */}
            {keepSecondRow && (
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
              aria-controls="mobile-nav-drawer"
              className="md:hidden inline-flex items-center justify-center w-10 h-10 min-h-[44px] min-w-[44px] -ml-2 rounded-full text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
            >
              <Menu className="w-5 h-5" />
            </button>
            )}

            {/* Page identity remains accessible; mobile shows the brand instead. */}
            {hasOwnPageHeading ? (
              <p className="sr-only md:not-sr-only font-bold text-[18px] uppercase tracking-wider text-[#0F172A] shrink-0 leading-none">
                {pageLabel}
              </p>
            ) : (
              <h1 className="sr-only md:not-sr-only font-bold text-[18px] uppercase tracking-wider text-[#0F172A] shrink-0 leading-none">
                {pageLabel}
              </h1>
            )}

            {mobileTabs && (
              <nav aria-label="Job lists" data-testid="mobile-feed-tabs" className="sm:hidden flex flex-1 min-w-0 h-14 items-stretch">
                {mobileTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={tab.onClick}
                    aria-current={tab.active ? "page" : undefined}
                    className={`relative flex-1 min-w-0 flex flex-row items-center justify-center gap-1.5 px-1 text-[13px] leading-tight whitespace-nowrap cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#93C5FD] ${
                      tab.active
                        ? "font-bold text-[#2563EB] after:absolute after:bottom-0 after:inset-x-1 after:h-[3px] after:rounded-full after:bg-[#2563EB]"
                        : "font-medium text-[#475569] hover:text-[#0F172A]"
                    }`}
                  >
                    <span>{tab.label}</span>
                    {tab.count !== undefined && (
                      <span className={`text-[11px] font-bold leading-none px-1.5 py-0.5 rounded-full ${tab.active ? "bg-[#DBEAFE] text-[#1D4ED8]" : "bg-[#F1F5F9] text-[#475569]"}`}>
                        {tab.count}
                      </span>
                    )}
                  </button>
                ))}
              </nav>
            )}

            {/* Breadcrumb separator between Page Label and Tabs */}
            {tabs && tabs.length > 0 && (
              <span className="text-[#475569] font-semibold text-lg hidden sm:inline select-none leading-none">
                ›
              </span>
            )}

            {/* Optional Tabs (e.g. Recommended | Saved | Applied | External) */}
            {tabs && tabs.length > 0 && (
              <div className="hidden sm:flex items-center gap-1 sm:gap-2 ml-1 sm:ml-3 overflow-x-auto no-scrollbar">
                {tabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={tab.onClick}
                    className={`relative h-14 min-h-[44px] inline-flex items-center gap-1.5 px-2.5 sm:px-3 text-[14px] cursor-pointer whitespace-nowrap transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                      tab.active
                        ? "font-bold text-[#0F172A] after:absolute after:bottom-0 after:left-2 after:right-2 after:h-[2px] after:bg-[#0F172A]"
                        : "font-medium text-[#475569] hover:text-[#0F172A]"
                    }`}
                  >
                    <span>{tab.label}</span>
                    {tab.count !== undefined && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full font-bold bg-[#0F172A] text-white leading-none">
                        {tab.count}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* =================================================================== */}
          {/* RIGHT OF CENTRE: Fully Rounded Search Input                          */}
          {/* =================================================================== */}
          {onSearchChange && (
            <div className="flex-1 max-w-xs sm:max-w-sm hidden md:block mx-2">
              <div className="relative">
                <Search className="w-4 h-4 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  aria-label="Search by job title, company, or keyword"
                  data-tour="tour-search"
                  value={searchValue || ""}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder={searchPlaceholder}
                  className="w-full h-9 pl-9 pr-8 rounded-full bg-[#F1F5F9] text-[13px] text-[#0F172A] placeholder-[#475569] border border-transparent focus:border-[#93C5FD] focus:bg-white focus:outline-none transition-all duration-200"
                />
                {searchValue && (
                  <button
                    type="button"
                    onClick={() => onSearchChange("")}
                    aria-label="Clear search text"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[#475569] hover:text-[#0F172A] p-0.5 rounded-full hover:bg-slate-200 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* =================================================================== */}
          {/* FAR RIGHT: Avatar & Menu (User) OR Log In & Get Started (Guest)    */}
          {/* =================================================================== */}
          {user ? (
            <div className={`${mobileHide} items-center gap-2.5 sm:gap-3 shrink-0`}>
              {/* Promo pill matching signed-in reference */}
              {isPro === false && (
                <Link prefetch={false}
                  href="/pricing"
                  aria-label="Upgrade to Pro"
                  className="hidden xl:inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 text-xs font-bold text-[#1E3A8A] hover:border-blue-300 transition-colors shadow-2xs shrink-0"
                >
                  <span className="w-4 h-4 rounded-full bg-[#2563EB] text-white flex items-center justify-center text-[10px]">⚡</span>
                  <span>Upgrade to Pro</span>
                  <span className="text-[#2563EB] font-bold">›</span>
                </Link>
              )}

              {/* Mobile search toggle if search is enabled */}
              {onSearchChange && (
                <button
                  type="button"
                  onClick={() => setMobileSearchOpen(!mobileSearchOpen)}
                  aria-label="Toggle search input"
                  className="md:hidden w-10 h-10 min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                >
                  <Search className="w-4 h-4" />
                </button>
              )}

              {/* Circular avatar with user's initial on #2563EB + full name bold 13px + Dropdown */}
              <div className="relative max-md:hidden">
                <button
                  type="button"
                  onClick={() => setAvatarMenuOpen((prev) => !prev)}
                  aria-label="User avatar menu"
                  aria-haspopup="true"
                  aria-expanded={avatarMenuOpen}
                  className="flex items-center justify-center gap-2 min-h-[44px] min-w-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] rounded-full cursor-pointer"
                >
                  <div className="w-8 h-8 rounded-full bg-[#2563EB] text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs">
                    {userInitial}
                  </div>
                  {pathname !== "/jobs" && (
                    <span className="font-bold text-[13px] text-[#0F172A] hidden lg:inline truncate max-w-[120px]">
                      {displayName}
                    </span>
                  )}
                  <ChevronDown className={`w-3 h-3 text-[#475569] hidden sm:inline transition-transform ${avatarMenuOpen ? "rotate-180" : ""}`} />
                </button>

                {avatarMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-40" role="presentation" onClick={() => setAvatarMenuOpen(false)} />
                    <div
                      data-testid="avatar-menu-dropdown"
                      className="absolute right-0 top-full mt-2 w-56 bg-white border border-[#E2E8F0] rounded-xl shadow-xl z-50 overflow-hidden text-left py-1.5 animate-fadeIn"
                    >
                      <div className="px-4 py-2.5 border-b border-[#F1F5F9]">
                        <p className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider">Signed in as</p>
                        <p className="text-[13px] font-bold text-[#0F172A] truncate mt-0.5">{displayName}</p>
                        <p className="text-[11px] text-[#475569] truncate">{user?.email}</p>
                      </div>

                      <div className="p-1 space-y-0.5">
                        <Link
                          href="/profile"
                          prefetch={prefetchFor("/profile", pathname)}
                          onClick={() => setAvatarMenuOpen(false)}
                          className="flex items-center gap-2.5 px-3 py-2 text-[13px] text-[#0F172A] hover:bg-[#EFF6FF] hover:text-[#2563EB] rounded-lg transition-colors font-medium"
                        >
                          <UserIcon className="w-4 h-4 text-[#475569]" />
                          <span>Profile</span>
                        </Link>
                        <Link
                          href="/settings"
                          prefetch={prefetchFor("/settings", pathname)}
                          onClick={() => setAvatarMenuOpen(false)}
                          className="flex items-center gap-2.5 px-3 py-2 text-[13px] text-[#0F172A] hover:bg-[#EFF6FF] hover:text-[#2563EB] rounded-lg transition-colors font-medium"
                        >
                          <Settings className="w-4 h-4 text-[#475569]" />
                          <span>Settings</span>
                        </Link>
                        <div className="my-1 border-t border-[#F1F5F9]" />
                        <button
                          type="button"
                          onClick={async () => {
                            setAvatarMenuOpen(false);
                            await signOutUser();
                            router.push("/");
                          }}
                          className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] text-[#DC2626] hover:bg-[#FEF2F2] rounded-lg transition-colors font-medium text-left cursor-pointer"
                        >
                          <LogOut className="w-4 h-4" />
                          <span>Sign Out</span>
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Plan Pill ("Free" or "Pro") with neutral outline */}
              {!hidePlanPill && isPro !== undefined && (
                <span className="max-md:hidden px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[#CBD5E1] text-[#475569] bg-white shadow-none shrink-0">
                  {isPro ? "Pro" : "Free"}
                </span>
              )}
            </div>
          ) : (
            <div className={`${mobileHide} items-center gap-2 sm:gap-2.5 shrink-0`}>
              {/* Mobile search toggle if search is enabled */}
              {onSearchChange && (
                <button
                  type="button"
                  onClick={() => setMobileSearchOpen(!mobileSearchOpen)}
                  aria-label="Toggle search input"
                  className="md:hidden w-10 h-10 min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                >
                  <Search className="w-4 h-4" />
                </button>
              )}

              {/* Guest Action Buttons: Log in + Get started. Not rendered while the session is still unknown. */}
              {authResolved && (<>
              <Link prefetch={false}
                href="/login"
                className="inline-flex items-center justify-center h-9 px-3.5 sm:px-4 rounded-full text-[13px] font-medium text-[#0F172A] hover:bg-[#F1F5F9] transition-all duration-200 min-h-[44px] sm:min-h-[36px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
              >
                Log in
              </Link>
              <Link prefetch={false}
                href="/signup"
                className="inline-flex items-center justify-center h-9 px-4 sm:px-5 rounded-full text-[13px] font-medium bg-[#2563EB] text-white hover:bg-[#1D4ED8] active:bg-[#1E40AF] transition-all duration-200 min-h-[44px] sm:min-h-[36px] shadow-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] focus-visible:ring-offset-1"
              >
                Get started
              </Link>
              </>)}
            </div>
          )}
        </div>

        {/* Mobile search dropdown bar when toggled */}
        {onSearchChange && mobileSearchOpen && (
          <div className="md:hidden px-4 py-2 bg-white border-b border-[#E2E8F0]">
            <div className="relative">
              <Search className="w-4 h-4 text-[#475569] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                autoFocus
                aria-label="Search by job title, company, or keyword"
                value={searchValue || ""}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={searchPlaceholder}
                className="w-full h-11 pl-10 pr-12 rounded-full bg-[#F1F5F9] text-[13px] text-[#0F172A] placeholder-[#475569] border border-transparent focus:border-[#93C5FD] focus:bg-white focus:outline-none transition-all duration-200"
              />
              {searchValue && (
                <button
                  type="button"
                  onClick={() => onSearchChange("")}
                  aria-label="Clear search text"
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 min-w-[44px] min-h-[44px] flex items-center justify-center text-[#475569] hover:text-[#0F172A] rounded-full hover:bg-slate-200/60 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      {/* =================================================================== */}
      {/* MOBILE FULL-HEIGHT DRAWER (0.3s cubic-bezier slide-in from left)    */}
      {/* =================================================================== */}
      {/* Backdrop: raised to z-[60] above CookieNotice z-50 */}
      <div
        role="presentation"
        onClick={() => {
          setDrawerOpen(false);
          menuButtonRef.current?.focus();
        }}
        className={`fixed inset-0 bg-[#0F172A]/60 z-[60] transition-opacity duration-300 md:hidden ${
          drawerOpen ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
      />

      {/* Drawer: raised to z-[61] above backdrop z-[60] and CookieNotice z-50; scrollable on short screens */}
      <div
        ref={drawerRef}
        id="mobile-nav-drawer"
        role="dialog"
        aria-label="Mobile Navigation"
        aria-modal="true"
        aria-hidden={!drawerOpen}
        inert={(!drawerOpen ? "" : undefined) as any}
        className={`fixed inset-y-0 left-0 z-[61] w-full max-w-[280px] bg-white h-full shadow-2xl flex flex-col justify-between p-5 transition-transform duration-300 ease-[cubic-bezier(0.2,0,0,1)] md:hidden overflow-y-auto overscroll-contain ${
          drawerOpen ? "translate-x-0" : "-translate-x-full invisible pointer-events-none"
        }`}
      >
        <div className="space-y-4 min-h-0">
          {/* Header: Brand Logo + Close */}
          <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0]">
            <Link
              href="/"
              onClick={() => setDrawerOpen(false)}
              aria-label="Career Monke home"
              className="flex items-center min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
            >
              <BrandIcon variant="full" width={32} height={39} className="h-8 w-auto" />
            </Link>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={() => {
                setDrawerOpen(false);
                menuButtonRef.current?.focus();
              }}
              aria-label="Close navigation menu"
              className="inline-flex items-center justify-center w-10 h-10 min-h-[44px] min-w-[44px] rounded-full text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Navigation Links */}
          <nav aria-label="Mobile Primary Navigation" className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = item.isActive(pathname);
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  prefetch={prefetchFor(item.href, pathname)}
                  onClick={() => setDrawerOpen(false)}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-3 px-3 py-2 min-h-[44px] rounded-xl text-[14px] transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                    active
                      ? "bg-[#EFF6FF] text-[#2563EB] font-bold"
                      : "text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] font-medium"
                  }`}
                >
                  <Icon className="w-5 h-5 stroke-[1.75] shrink-0" />
                  <span>{item.label}</span>
                </Link>
              );
            })}

            {/* Settings Link */}
            <Link
              href="/settings"
              prefetch={prefetchFor("/settings", pathname)}
              onClick={() => setDrawerOpen(false)}
              aria-current={pathname === "/settings" ? "page" : undefined}
              className={`flex items-center gap-3 px-3 py-2 min-h-[44px] rounded-xl text-[14px] transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                pathname === "/settings"
                  ? "bg-[#EFF6FF] text-[#2563EB] font-bold"
                  : "text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] font-medium"
              }`}
            >
              <Settings className="w-5 h-5 stroke-[1.75] shrink-0" />
              <span>Settings</span>
            </Link>
          </nav>
        </div>

        {/* Drawer Footer: User Profile & Sign Out (User) OR Log In & Get Started (Guest) */}
        <div className="pt-3 border-t border-[#E2E8F0] space-y-2 shrink-0">
          {user ? (
            <>
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-[#2563EB] text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs">
                  {userInitial}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-bold text-[#0F172A] truncate">
                    {displayName}
                  </p>
                  <p className="text-[11px] text-[#475569] truncate">
                    {user?.email || "Signed in"}
                  </p>
                </div>
                {isPro !== undefined && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border border-[#CBD5E1] text-[#475569] bg-white shrink-0">
                    {isPro ? "Pro" : "Free"}
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={handleSignOut}
                className="w-full min-h-[44px] flex items-center gap-2.5 px-3 py-2 rounded-xl text-[14px] font-medium text-rose-600 hover:bg-rose-50 hover:text-rose-700 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </>
          ) : !authResolved ? null : (
            <div className="space-y-2">
              <Link prefetch={false}
                href="/login"
                onClick={() => setDrawerOpen(false)}
                className="w-full min-h-[44px] rounded-full border border-[#CBD5E1] text-[#0F172A] hover:bg-[#F1F5F9] flex items-center justify-center font-medium text-[14px] transition-colors"
              >
                Log in
              </Link>
              <Link prefetch={false}
                href="/signup"
                onClick={() => setDrawerOpen(false)}
                className="w-full min-h-[44px] rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] active:bg-[#1E40AF] text-white flex items-center justify-center font-medium text-[14px] shadow-sm transition-colors"
              >
                Get started
              </Link>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
