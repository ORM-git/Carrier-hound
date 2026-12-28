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
   * Whether the session read has settled (main, 28 Dec 2026). `AppTopBar` already knows how to render while it has
   * not - neither the guest pair nor an avatar - but it defaults to "settled", so a page that says nothing tells the
   * bar that a null user is a guest. /resume is a client page whose user starts null, so a signed-in reader saw
   * "Log in / Get started" over their own resume for the whole first auth read.
   */
  authResolved?: boolean;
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
            authResolved={authResolved}
            pageLabel={pageLabel}
            tabs={tabs}
            searchValue={searchValue}
            onSearchChange={onSearchChange}
            searchPlaceholder={searchPlaceholder}
            user={user}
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
          {children}
        </main>
      </div>
    </div>
  );
}
