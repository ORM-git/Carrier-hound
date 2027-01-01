"use client";

import React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import BrandIcon from "@/components/BrandIcon";
import { useSidebarMode } from "@/lib/sidebar";
import {
  Briefcase,
  FileText,
  User as UserIcon,
  CheckSquare,
  Globe,
  CreditCard,
  Settings,
  ChevronLeft,
  ChevronRight,
  Lock,
} from "lucide-react";
import ResumeGateLink from "@/components/billing/ResumeGateLink";

export interface NavItem {
  id: string;
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  isActive: (pathname: string) => boolean;
  /**
   * This destination is gated behind the reader's plan. The rail names the gate before the click (23 Dec, live walk):
   * Tracker sat here as an ordinary nav item and went straight to /pricing. The href does not change and the route
   * still decides - this only says what the item is.
   */
  proOnly?: boolean;
}

// Routes a signed-out visitor is not about to open: prefetching them costs bytes
// on the feed's first load for no benefit, so the rail links to them cold.
export const NO_PREFETCH_HREFS = new Set(["/pricing", "/privacy", "/privacy-policy", "/login", "/signup"]);

/**
 * The `prefetch` value for an in-app nav link.
 *
 * A prefetch of the route you are already on is always waste: it re-fetches the
 * payload the page is rendering and parses it on the main thread. The nav arrays
 * here and in AppTopBar are the same items on every page, so on /jobs the rail
 * was prefetching /jobs, on /resume /resume, and so on for each item. The check
 * has to happen at render time, because whether a link is the current route
 * depends on where the reader is, not on which file the link lives in.
 */
export function prefetchFor(href: string, pathname: string): false | undefined {
  const path = href.split("?")[0].replace(/\/$/, "") || "/";
  const here = (pathname || "/").split("?")[0].replace(/\/$/, "") || "/";
  if (path === here) return false;
  return NO_PREFETCH_HREFS.has(href) ? false : undefined;
}

/** How the rail prefetches the routes it links to. See NavPrefetchLink. */
export type NavPrefetchMode = "eager" | "intent";

/**
 * A rail link, with the prefetch policy the page asked for.
 *
 * "eager" (the default) is plain next/link: every visible nav route is prefetched the moment the rail renders.
 * "intent" renders the links cold and warms a route only when the reader shows intent (hover, focus, touch).
 *
 * /jobs asks for "intent" (15 Dec). One guest load there fired six nav prefetches - /, /resume, /tracker,
 * /profile, /radar, /settings - plus the chunks behind them, all inside the window between the route commit and
 * the first tour step, and none of them was a route the reader had asked for. Those routes are warmed on idle
 * instead (NavPrefetchOnIdle), so a tap that opens one is still instant once the page has settled.
 */
export function NavPrefetchLink({
  mode,
  href,
  prefetch,
  onMouseEnter,
  onFocus,
  onTouchStart,
  ...rest
}: React.ComponentProps<typeof Link> & { mode: NavPrefetchMode; href: string }) {
  const router = useRouter();
  const deferred = mode === "intent";
  const warm = React.useCallback(() => {
    if (prefetch === false) return;
    router.prefetch(String(href));
  }, [href, prefetch, router]);
  return (
    <Link
      {...rest}
      href={href}
      prefetch={deferred ? false : prefetch}
      onMouseEnter={
        deferred
          ? (event) => {
              warm();
              onMouseEnter?.(event);
            }
          : onMouseEnter
      }
      onFocus={
        deferred
          ? (event) => {
              warm();
              onFocus?.(event);
            }
          : onFocus
      }
      onTouchStart={
        deferred
          ? (event) => {
              warm();
              onTouchStart?.(event);
            }
          : onTouchStart
      }
    />
  );
}

/**
 * Warms the nav routes once the browser is idle, for pages that render their nav in "intent" mode.
 *
 * It waits for the load event and gives the idle callback a long timeout, so the prefetches land after the page's
 * own work rather than inside it: on /jobs that window ends when the tour opens. A save-data reader gets nothing.
 */
export function NavPrefetchOnIdle({ hrefs }: { hrefs: string[] }) {
  const router = useRouter();
  const key = hrefs.join("|");
  React.useEffect(() => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData) return;
    let cancelled = false;
    let idleHandle: number | undefined;
    let timeoutHandle: number | undefined;
    const warm = () => {
      if (cancelled || document.visibilityState !== "visible") return;
      for (const href of key.split("|")) if (href) router.prefetch(href);
    };
    const idle = (
      window as Window & { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number }
    ).requestIdleCallback;
    const cancelIdle = (window as Window & { cancelIdleCallback?: (handle: number) => void }).cancelIdleCallback;
    const schedule = () => {
      if (typeof idle === "function") idleHandle = idle(warm, { timeout: 20000 });
      else timeoutHandle = window.setTimeout(warm, 20000);
    };
    if (document.readyState === "complete") {
      schedule();
      // The scheduled warm is cancelled on unmount, not just ignored: a 20s timer that outlives the nav is a leak.
      return () => {
        cancelled = true;
        if (idleHandle !== undefined) cancelIdle?.(idleHandle);
        if (timeoutHandle !== undefined) window.clearTimeout(timeoutHandle);
      };
    }
    window.addEventListener("load", schedule, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener("load", schedule);
      if (idleHandle !== undefined) cancelIdle?.(idleHandle);
      if (timeoutHandle !== undefined) window.clearTimeout(timeoutHandle);
    };
  }, [key, router]);
  return null;
}

export const NAV_ITEMS: NavItem[] = [
  {
    id: "jobs",
    label: "Jobs",
    href: "/jobs",
    icon: Briefcase,
    isActive: (p) => p === "/jobs" || p.startsWith("/job-search") || p.startsWith("/job-detail"),
  },
  {
    id: "resume",
    label: "Resume",
    href: "/resume",
    icon: FileText,
    isActive: (p) => p === "/resume",
    // Owner, 29 Dec 2026: "resume section ko lock kardo". The rail is the route a Free reader actually takes - it sits
    // on every signed-in page - so the item reads as gated before it is clicked, exactly as Tracker's does. What is
    // gated does not change: the href is still /resume and the route still decides, which is why no link anywhere else
    // in the app was gated to match.
    proOnly: true,
  },
  {
    id: "tracker",
    label: "Tracker",
    href: "/tracker",
    icon: CheckSquare,
    isActive: (p) => p === "/tracker" || p === "/applications",
    // Live walk, 23 Dec: a Free reader's sidebar carried Tracker as an ordinary destination, and the tap landed on
    // /pricing?next=%2Ftracker - the gate was named one click later, by the paywall, and never by the item. The item
    // now reads as gated before it is clicked, the same treatment the Pro-locked filter chips use. What is gated does
    // not change: the href is still /tracker and the route still decides.
    proOnly: true,
  },
  {
    id: "profile",
    label: "Profile",
    href: "/profile",
    icon: UserIcon,
    isActive: (p) => p === "/profile",
  },
  {
    id: "radar",
    label: "Radar",
    href: "/radar",
    icon: Globe,
    isActive: (p) => p === "/radar",
  },
  {
    id: "pricing",
    label: "Pricing",
    href: "/pricing",
    icon: CreditCard,
    isActive: (p) => p === "/pricing",
  },
];

interface AppIconRailProps {
  currentRoute?: string;
  /** The reader's plan, when the host knows it. `undefined` means unknown, and an unknown plan draws no lock: we do
   * not mark a destination as gated without knowing that it is. */
  isPro?: boolean;
  planUnknown?: boolean;
  /** "eager" (default) prefetches every visible nav route on mount. "intent" warms a route on hover, focus or
   * touch and leaves the idle pass to NavPrefetchOnIdle. /jobs passes "intent". */
  prefetchMode?: NavPrefetchMode;
}

export default function AppIconRail({ currentRoute, prefetchMode = "eager", isPro, planUnknown = false }: AppIconRailProps) {
  const pathname = usePathname() || currentRoute || "/jobs";
  const { isExpanded, toggle } = useSidebarMode();

  return (
    <>
      {/* ========================================================================= */}
      {/* DESKTOP SIDEBAR (DUAL-MODE: 72px NARROW RAIL vs 240px EXPANDED SIDEBAR)  */}
      {/* Smooth 300ms cubic-bezier transition, hidden on mobile (hidden md:flex)   */}
      {/* User-selected mode persisted via localStorage and reactive custom event   */}
      {/* ========================================================================= */}
      <aside
        data-testid="app-icon-rail"
        data-sidebar-mode={isExpanded ? "expanded" : "narrow"}
        className={`fixed left-0 top-0 bottom-[var(--cm-cookie-notice-height,0px)] bg-white border-r border-[#E2E8F0] z-40 hidden md:flex flex-col justify-between select-none transition-[width] duration-300 ease-[cubic-bezier(0.2,0,0,1)] ${
          isExpanded ? "w-[240px] py-3 px-3" : "w-[72px] py-3 items-center"
        }`}
      >
        <div className="flex flex-col items-center w-full">
          {/* =================================================================== */}
          {/* SIDEBAR HEADER: LOGO + ACCESSIBLE EXPAND / COLLAPSE TOGGLE         */}
          {/* =================================================================== */}
          {isExpanded ? (
            /* Expanded Mode Header: Brand Mark + Career Monke Text + Collapse Button */
            <div className="flex items-center justify-between w-full pb-3 border-b border-[#E2E8F0] px-1">
              <NavPrefetchLink mode={prefetchMode}
                href="/"
                aria-label="Career Monke home"
                className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
              >
                <BrandIcon variant="full" height={32} className="h-8 w-auto" />
              </NavPrefetchLink>

              <button
                type="button"
                onClick={toggle}
                aria-label="Collapse sidebar"
                aria-expanded={true}
                className="w-8 h-8 rounded-lg flex items-center justify-center text-[#090E34] hover:text-[#2563EB] hover:bg-[#EFF6FF] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
              >
                <ChevronLeft className="w-5 h-5 stroke-[2]" />
              </button>
            </div>
          ) : (
            /* Narrow Mode Header: Logo Mark + Expand Button */
            <div className="flex flex-col items-center gap-2 w-full">
              <NavPrefetchLink mode={prefetchMode}
                href="/"
                aria-label="Career Monke home"
                className="w-[48px] h-[48px] flex items-center justify-center rounded-xl hover:bg-[#F8FAFC] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
              >
                <div className="w-8 h-8 rounded-full bg-white flex items-center justify-center p-0.5 border border-[#E2E8F0] shadow-xs shrink-0">
                  <BrandIcon className="w-6 h-6" />
                </div>
              </NavPrefetchLink>

              <button
                type="button"
                onClick={toggle}
                aria-label="Expand sidebar"
                aria-expanded={false}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#090E34] hover:text-[#2563EB] hover:bg-[#EFF6FF] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
              >
                <ChevronRight className="w-4 h-4 stroke-[2]" />
              </button>
            </div>
          )}

          {/* =================================================================== */}
          {/* PRIMARY NAVIGATION ITEMS (Jobs, Resume, Tracker, Profile, Radar, Pricing) */}
          {/* =================================================================== */}
          <nav
            aria-label="Application Rail"
            className={
              isExpanded
                ? "flex flex-col gap-1.5 w-full mt-3"
                : "flex flex-col items-center gap-2 w-full px-2 mt-2"
            }
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = item.isActive(pathname);
              // A Pro destination reads as gated only when the plan is known and it is not Pro. An unknown plan draws
              // nothing, because a lock we cannot justify is its own inaccuracy.
              const gated = item.proOnly === true && isPro === false && !planUnknown;
              const label = gated ? `${item.label}: Pro feature` : item.label;

              // Resume goes through the shared guard: a Free reader lands on /pricing with the line that says why,
              // from wherever they clicked, instead of being bounced by the route and offered the link again
              // (1 Jan 2027). The other items keep NavPrefetchLink's prefetch modes.
              const ItemLink = item.id === "resume" ? ResumeGateLink : NavPrefetchLink;
              const itemLinkProps = item.id === "resume" ? {} : { mode: prefetchMode };

              if (isExpanded) {
                /* Expanded Mode: Full-width row, 20px icon + 14px label, hover highlight */
                return (
                  <ItemLink {...(itemLinkProps as { mode?: "hover" | "viewport" | "none" })}
                    key={item.id}
                    href={item.href}
                    prefetch={prefetchFor(item.href, pathname)}
                    aria-label={label}
                    title={gated ? `${item.label} is part of Pro` : undefined}
                    data-locked={gated ? "true" : undefined}
                    aria-current={active ? "page" : undefined}
                    className={`w-full h-[46px] flex items-center gap-3 px-3 rounded-[12px] transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 relative group ${
                      active
                        ? "bg-[#EFF6FF] text-[#2563EB] font-bold border-l-[3px] border-[#2563EB] shadow-xs hover:bg-[#DBEAFE]"
                        : "text-[#090E34] font-medium border-l-[3px] border-transparent hover:text-[#2563EB] hover:bg-[#F0F7FF] hover:border-[#93C5FD] hover:ring-1 hover:ring-[#BFDBFE]/50"
                    }`}
                  >
                    <Icon className={`w-5 h-5 stroke-[1.75] shrink-0 transition-colors ${
                      active ? "text-[#2563EB]" : "text-[#090E34] group-hover:text-[#2563EB]"
                    }`} />
                    <span className={`text-[14px] leading-none tracking-tight ${gated ? "text-[#64748B]" : ""}`}>
                      {item.label}
                    </span>
                    {gated ? <Lock className="w-3.5 h-3.5 shrink-0 text-[#94A3B8] ml-auto" aria-hidden="true" /> : null}
                  </ItemLink>
                );
              }

              /* Narrow Mode: 56x56px icon-over-label, 8px side inset (px-2), 64px pitch (gap-2) */
              return (
                <ItemLink {...(itemLinkProps as { mode?: "hover" | "viewport" | "none" })}
                  key={item.id}
                  href={item.href}
                  prefetch={prefetchFor(item.href, pathname)}
                  aria-label={label}
                  title={gated ? `${item.label} is part of Pro` : undefined}
                  data-locked={gated ? "true" : undefined}
                  aria-current={active ? "page" : undefined}
                  className={`w-[56px] h-[56px] flex flex-col items-center justify-center rounded-[12px] transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 relative group ${
                    active
                      ? "bg-[#EFF6FF] text-[#2563EB] font-bold shadow-xs hover:bg-[#DBEAFE] ring-1 ring-[#93C5FD] border border-[#BFDBFE]"
                      : "text-[#090E34] font-medium hover:text-[#2563EB] hover:bg-[#F0F7FF] hover:ring-1 hover:ring-[#BFDBFE]/60"
                  }`}
                >
                  <Icon className={`w-6 h-6 stroke-[1.75] transition-colors ${
                    active ? "text-[#2563EB]" : "text-[#090E34] group-hover:text-[#2563EB]"
                  }`} />
                  <span className={`text-[11px] leading-none mt-1 tracking-tight ${
                    active ? "font-bold text-[#1D4ED8]" : gated ? "font-medium text-[#64748B]" : "font-medium text-[#090E34]"
                  }`}>
                    {item.label}
                  </span>
                  {gated ? <Lock className="w-3 h-3 absolute top-1.5 right-1.5 text-[#94A3B8]" aria-hidden="true" /> : null}
                </ItemLink>
              );
            })}
          </nav>
        </div>

        {/* =================================================================== */}
        {/* BOTTOM OF SIDEBAR: FIXED SETTINGS LINK                              */}
        {/* =================================================================== */}
        <div
          className={
            isExpanded
              ? "flex flex-col gap-2 pt-2 border-t border-[#E2E8F0] w-full"
              : "flex flex-col items-center gap-2 pt-2 border-t border-[#E2E8F0] w-full px-2"
          }
        >
          {isExpanded ? (
            <NavPrefetchLink mode={prefetchMode}
              href="/settings"
              prefetch={prefetchFor("/settings", pathname)}
              aria-label="Settings"
              aria-current={pathname === "/settings" ? "page" : undefined}
              className={`w-full h-[46px] flex items-center gap-3 px-3 rounded-[12px] transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 relative group ${
                pathname === "/settings"
                  ? "bg-[#EFF6FF] text-[#2563EB] font-bold border-l-[3px] border-[#2563EB] shadow-xs hover:bg-[#DBEAFE]"
                  : "text-[#090E34] font-medium border-l-[3px] border-transparent hover:text-[#2563EB] hover:bg-[#F0F7FF] hover:border-[#93C5FD] hover:ring-1 hover:ring-[#BFDBFE]/50"
              }`}
            >
              <Settings className={`w-5 h-5 stroke-[1.75] shrink-0 transition-colors ${
                pathname === "/settings" ? "text-[#2563EB]" : "text-[#090E34] group-hover:text-[#2563EB]"
              }`} />
              <span className="text-[14px] leading-none tracking-tight">Settings</span>
            </NavPrefetchLink>
          ) : (
            <NavPrefetchLink mode={prefetchMode}
              href="/settings"
              prefetch={prefetchFor("/settings", pathname)}
              aria-label="Settings"
              aria-current={pathname === "/settings" ? "page" : undefined}
              className={`w-[56px] h-[56px] flex items-center justify-center rounded-xl transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 group ${
                pathname === "/settings"
                  ? "bg-[#EFF6FF] text-[#2563EB] shadow-xs hover:bg-[#DBEAFE] ring-1 ring-[#93C5FD] border border-[#BFDBFE]"
                  : "text-[#090E34] hover:text-[#2563EB] hover:bg-[#F0F7FF] hover:ring-1 hover:ring-[#BFDBFE]/60"
              }`}
            >
              <Settings className="w-5 h-5 stroke-[1.75] text-[#090E34] group-hover:text-[#2563EB] transition-colors" />
            </NavPrefetchLink>
          )}
        </div>
      </aside>

    </>
  );
}
