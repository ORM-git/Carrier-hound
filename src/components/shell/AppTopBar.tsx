"use client";

import React, { useState, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Search, Menu, X, ChevronDown } from "lucide-react";
import BrandIcon from "@/components/BrandIcon";
import { NavPrefetchLink, prefetchFor, type NavPrefetchMode } from "./AppIconRail";
import AppNavDrawer from "./AppNavDrawer";
import AccountMenu from "./AccountMenu";
import { signOutUser } from "@/lib/auth/session";
import { hardNavigate } from "@/lib/navigation/hardNavigate";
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
  /**
   * Whether the session read has settled. REQUIRED, with no default (main, 28 Dec 2026): it used to default to true,
   * which is a fail-open claim - "settled" - that nobody had established. A surface that forgot it showed a signed-in
   * reader "Log in / Get started" over their own session; /resume did exactly that on 28 Dec. Now the compiler asks
   * every caller, so the next forgotten surface is a type error rather than a flash on someone's page.
   *
   * While it is false a null user means "not known yet", not "guest": the bar shows neither the guest pair nor an
   * avatar (audit, 13 Dec: that flash was still on screen at 2.1s with the session live).
   */
  authResolved: boolean;
  /**
   * A public page's conversion path (main, 28 Dec 2026): "a logged-out visitor must still see the sign-in link on
   * /pricing at first paint". On a page a guest can read without a session, a null user is a guest until the session
   * says otherwise, so the guest pair renders while `authResolved` is still false and is replaced by the account the
   * moment the read settles as signed in. Default false: a page behind the session keeps the strict reading above,
   * where an unresolved session shows neither the pair nor an avatar (the 13 Dec flash).
   */
  guestPairBeforeSession?: boolean;
  /** Jobs feed only: below sm, the bar becomes one compact hamburger + these tabs row (no page label,
   * search or account controls; those stay in the hamburger drawer). sm and up are unchanged. */
  mobileTabs?: TopBarTab[];
  /** The page below already renders its own <h1>. The bar's page label then stops being a heading,
   *  so the document keeps one h1 per page (it was serving two on /pricing, /settings and /resume). */
  hasOwnPageHeading?: boolean;
  /** Nav prefetch policy for the in-app links in this bar. Default "eager"; /jobs passes "intent" so the bar
   * does not prefetch a nav route inside the page's first window (see NavPrefetchLink). */
  prefetchMode?: NavPrefetchMode;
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
  authResolved,
  guestPairBeforeSession = false,
  mobileTabs,
  hasOwnPageHeading = false,
  prefetchMode = "eager",
}: AppTopBarProps) {
  // Elements replaced by the compact mobile tab row are hidden below sm.
  const mobileHide = mobileTabs ? "hidden sm:flex" : "flex";
  // Who the bar draws in the account slot. Settled is the normal case; a public page opens on the guest reading.
  const guestPairVisible = authResolved || guestPairBeforeSession;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const pathname = usePathname() || "";
  // Owner order 6 Dec (mobile only): the second row goes away on every page except the Jobs feed, which keeps its
  // hamburger + tabs row exactly as before. Elsewhere the hamburger moves up beside the logo.
  const keepSecondRow = Boolean(mobileTabs) || pathname === "/jobs" || pathname.startsWith("/jobs/");

  const handleSignOut = async () => {
    // Terminal exit: replace the document rather than push a route a stalled network can leave pending.
    await signOutUser();
    setDrawerOpen(false);
    hardNavigate("/");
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
            /* Live walk, 18 Dec: at 390 with a guest's Log in / Get started / profile trio in the row, the wordmark
               ran under the Log in pill - measured brand link 56-187, Log in 157-220. The row is justify-between with
               two shrink-0 groups, so the brand could not give up a pixel and painted over its neighbour. The brand
               is the only element here that may shrink; the taps keep their 44px. */
            className="inline-flex items-center min-h-[44px] min-w-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
          >
            {/* The brand wordmark logo (same asset as the rail and drawer). */}
            <BrandIcon variant="full" height={28} className="h-7 w-auto max-w-full" priority />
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
          {!user && guestPairVisible && (
            <>
              <Link prefetch={false}
                href="/login"
                data-testid="app-mobile-guest-login"
                className="inline-flex items-center justify-center h-9 px-3 rounded-full text-[13px] font-medium text-[#0F172A] hover:bg-[#F1F5F9] transition-colors min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
              >
                Log in
              </Link>
              <Link prefetch={false}
                href="/signup?next=%2Fjobs"
                data-testid="app-mobile-guest-signup"
                className="inline-flex items-center justify-center h-9 px-3.5 rounded-full text-[13px] font-medium bg-[#2563EB] text-white hover:bg-[#1D4ED8] active:bg-[#1E40AF] transition-colors min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] focus-visible:ring-offset-1"
              >
                Get started
              </Link>
            </>
          )}
          {/* /profile sends a signed-out visitor to login with a return to the profile, so the same link serves guests. */}
          <NavPrefetchLink
            mode={prefetchMode}
            href="/profile"
            prefetch={prefetchFor("/profile", pathname)}
            aria-label="Open my profile"
            aria-current={pathname === "/profile" ? "page" : undefined}
            data-testid="app-mobile-profile-link"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] min-w-[44px] rounded-full text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
          >
            {user ? (
              <span className="w-8 h-8 rounded-full bg-[#2563EB] text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs" data-ph-mask="">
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
          </NavPrefetchLink>
          {user && !hidePlanPill && isPro !== undefined && (
            <span data-testid="app-mobile-plan-pill" className="px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[#CBD5E1] text-[#475569] bg-white shadow-none shrink-0">
              {isPro ? "Pro" : "Free"}
            </span>
          )}
        </div>
      </div>
      {/* 29 Dec 2026 (owner: "This bar should be same for all the tabs"): the bar row is 56px on every tab. On /jobs the
          tabs used to sit inside that row, which is why the feed's content started lower than the rest; they now have
          their own row beneath the bar, inside the same sticky header, and the header grows by that row instead. */}
      <header
        data-testid="app-top-bar"
        className={`sticky top-0 z-tk-header bg-white border-b border-[#E2E8F0] w-full pt-[env(safe-area-inset-top)] ${tabs && tabs.length > 0 ? "min-h-[calc(3.5rem_+_env(safe-area-inset-top))]" : "h-[calc(3.5rem_+_env(safe-area-inset-top))]"} ${keepSecondRow ? "" : "max-md:hidden"}`}
      >
        <div className="h-14 max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3 sm:gap-4">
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

              {/* Circular avatar with user's initial on #2563EB + full name bold 13px + Dropdown.
                  The panel itself is AccountMenu, which the Radar globe's own header uses too. */}
              <AccountMenu
                user={user}
                pathname={pathname}
                onSignOut={handleSignOut}
                className="max-md:hidden"
                trigger={({ open, toggle }) => (
                  <button
                    type="button"
                    onClick={toggle}
                    aria-label="User avatar menu"
                    aria-haspopup="true"
                    aria-expanded={open}
                    className="flex items-center justify-center gap-2 min-h-[44px] min-w-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] rounded-full cursor-pointer"
                  >
                    <div className="w-8 h-8 rounded-full bg-[#2563EB] text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs" data-ph-mask="">
                      {userInitial}
                    </div>
                    {/* Owner, 29 Dec 2026, from the 1280 frames: /jobs showed the avatar and the pill with no name
                        while every other page showed avatar, name and pill. The name is one text node in the account
                        slot on every page now; the slot itself, the bar's height, the tabs row and the pill are
                        untouched. It stays `hidden lg:inline`, so the phone bar is exactly as it was - at 390 both
                        pages already showed avatar and pill with no name. The display name falls back to the email's
                        local part: masked in replays (data-ph-mask). */}
                    <span className="font-bold text-[13px] text-[#0F172A] hidden lg:inline truncate max-w-[120px]" data-ph-mask="">
                      {displayName}
                    </span>
                    <ChevronDown className={`w-3 h-3 text-[#475569] hidden sm:inline transition-transform ${open ? "rotate-180" : ""}`} />
                  </button>
                )}
              />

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

              {/* Guest Action Buttons: Log in + Get started. Not rendered while the session is still unknown, unless
                  the page is public and asked for the guest reading first (see guestPairBeforeSession). */}
              {guestPairVisible && (<>
              <Link prefetch={false}
                href="/login"
                className="inline-flex items-center justify-center h-9 px-3.5 sm:px-4 rounded-full text-[13px] font-medium text-[#0F172A] hover:bg-[#F1F5F9] transition-all duration-200 min-h-[44px] sm:min-h-[36px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
              >
                Log in
              </Link>
              <Link prefetch={false}
                href="/signup?next=%2Fjobs"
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

        {/* Tabs row: the /jobs feed's own row, below the 56px bar, so the bar itself is identical on every tab. */}
        {tabs && tabs.length > 0 && (
          <div data-testid="app-top-bar-tabs" className="hidden sm:block border-t border-[#F1F5F9] bg-white">
            <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 flex items-center gap-1 sm:gap-2 overflow-x-auto no-scrollbar">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={tab.onClick}
                  className={`relative h-10 min-h-[40px] inline-flex items-center gap-1.5 px-2.5 sm:px-3 text-[14px] cursor-pointer whitespace-nowrap transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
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
          </div>
        )}
      </header>

      <AppNavDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        user={user}
        isPro={isPro}
        authResolved={authResolved}
        pathname={pathname}
        onSignOut={handleSignOut}
        returnFocusRef={menuButtonRef}
      />
    </>
  );
}
