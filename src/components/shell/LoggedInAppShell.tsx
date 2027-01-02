"use client";

import React, { useEffect } from "react";
import { useRouter } from "next/navigation";
import AppIconRail from "./AppIconRail";
import AppTopBar, { TopBarTab } from "./AppTopBar";
import { useSidebarMode } from "@/lib/sidebar";
import type { User } from "@supabase/supabase-js";

const USER_EMAIL_KEY = "careermonke_user_email";

interface LoggedInAppShellProps {
  pageLabel: string;
  tabs?: TopBarTab[];
  searchValue?: string;
  onSearchChange?: (val: string) => void;
  searchPlaceholder?: string;
  user?: User | null;
  /**
   * Whether the page's session read has settled. REQUIRED, no default (main, 28 Dec 2026): the bar's copy used to
   * default to true, so a page that never passed it claimed "settled" without establishing it, and a signed-in reader
   * saw "Log in / Get started" painted over their own session - /resume did exactly that. Every page here loads its
   * user asynchronously, so every page has a moment where this is false; pass the flag, do not assume it.
   */
  authResolved: boolean;
  /**
   * The page is public and keeps its sign-in link while the session is still being read (main, 28 Dec 2026): a
   * logged-out visitor must see it at first paint. Forwarded to the bar; default false, so every page behind the
   * session keeps the strict reading where an unresolved session paints neither the pair nor an avatar.
   */
  guestPairBeforeSession?: boolean;
  isPro?: boolean;
  mainClassName?: string;
  hideFooter?: boolean;
  /** The page renders its own <h1>; the bar's label then stops being a heading. */
  hasOwnPageHeading?: boolean;
  /**
   * Mask every text node under <main> in session replays (17 Dec). Default true: a page is masked until it opts
   * out, so a new page cannot start recording text by accident. Opt out only for a page that carries no personal
   * text (pricing, radar) - the marker is what keeps resume, profile and contact text out of replays.
   */
  maskContent?: boolean;
  /**
   * The page draws its own header and must not get the white app bar above it. Radar only: the globe's dark
   * header carries the same hamburger, account menu and plan link, so leaving the bar in place stacked two
   * navbars on top of each other (owner, 14 Dec). Nothing else about the shell changes: the icon rail, main and
   * footer stay, and every page that does not pass this keeps its bar exactly as it is.
   */
  hideTopBar?: boolean;
  children: React.ReactNode;
}

export default function LoggedInAppShell({
  pageLabel,
  tabs,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  user,
  authResolved,
  guestPairBeforeSession = false,
  isPro,
  mainClassName,
  hideFooter = false,
  hasOwnPageHeading = false,
  maskContent = true,
  hideTopBar = false,
  children,
}: LoggedInAppShellProps) {
  const { isExpanded } = useSidebarMode();
  const router = useRouter();

  // Cross-tab state sync: when another tab signs out, the user-email key is
  // removed from localStorage and every other open app tab is sent to
  // /login instead of sitting on a stale authenticated view. Same-tab
  // sign-out already redirects through UserMenu.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === USER_EMAIL_KEY && event.newValue === null) {
        router.replace("/login");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [router]);

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col font-sans">
      {/* Left Icon Rail / Sidebar (dual-mode 72px / 240px on desktop, hidden on mobile) */}
      <AppIconRail />

      {/* Top Bar + Content area (offset dynamically by 72px or 240px on desktop) */}
      <div
        className={`flex-1 flex flex-col min-w-0 pb-6 md:pb-0 transition-[padding] duration-300 ease-[cubic-bezier(0.2,0,0,1)] ${
          isExpanded ? "md:pl-[240px]" : "md:pl-[72px]"
        }`}
      >
        {!hideTopBar && (
          <AppTopBar
            pageLabel={pageLabel}
            tabs={tabs}
            searchValue={searchValue}
            onSearchChange={onSearchChange}
            searchPlaceholder={searchPlaceholder}
            user={user}
            authResolved={authResolved}
            guestPairBeforeSession={guestPairBeforeSession}
            isPro={isPro}
            hasOwnPageHeading={hasOwnPageHeading}
          />
        )}
        <main
          id="main-content"
          className={mainClassName || "flex-1 min-w-0"}
          // Session-replay text masking: see REPLAY_MASK_TEXT_SELECTOR in src/lib/analytics/posthog.ts.
          data-ph-mask={maskContent ? "" : undefined}
        >
          {/* The cookie notice is fixed to the bottom of the window, so the frame leaves room for it once, for every
              page inside it (2 Jan 2027). It used to be copied into individual pages, which is why /settings, /resume
              and /profile could still end under the notice: a page that forgot the copy had no room at all.
              It sits on a wrapper INSIDE <main>, not on <main> itself: a page may pass its own mainClassName with its
              own bottom padding (/tracker passes pb-8 md:pb-24 lg:pb-12), and two padding classes on one element are
              decided by Tailwind's emission order, not by which one was meant. On a wrapper it can only add. The height
              is the variable CookieNotice already measures and sets; it is 0px when the notice is not there. */}
          <div className="pb-[var(--cm-cookie-notice-height,0px)] [&_button]:scroll-mb-[var(--cm-cookie-notice-height,0px)]">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
