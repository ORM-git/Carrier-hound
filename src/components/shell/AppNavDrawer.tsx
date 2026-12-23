"use client";

import React, { useEffect, useRef } from "react";
import Link from "next/link";
import { LogOut, Settings, X } from "lucide-react";
import BrandIcon from "@/components/BrandIcon";
import { NAV_ITEMS, prefetchFor } from "./AppIconRail";
import type { User } from "@supabase/supabase-js";

/**
 * The app's one navigation drawer.
 *
 * It lived inside AppTopBar until the Radar page needed it without that bar: the Radar globe draws its own
 * dark header, and the owner asked for that header's hamburger to open the same menu the white bar's did
 * rather than a second, look-alike menu (14 Dec). AppTopBar still renders it and nothing about it changed
 * when it moved here.
 */
export interface AppNavDrawerProps {
  open: boolean;
  onClose: () => void;
  user?: User | null;
  isPro?: boolean;
  authResolved?: boolean;
  pathname: string;
  onSignOut: () => void | Promise<void>;
  /** Element focus returns to when the drawer closes, normally the button that opened it. */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  /** Defaults to the app bar's id; a second host passes its own so two drawers never share an id. */
  id?: string;
  /**
   * The width at which the drawer disappears, as the Tailwind class that hides it. The app bar's drawer goes
   * at `md`; the Radar globe's own header keeps its hamburger until 899px, so its drawer has to live that long
   * too or the button would do nothing in between.
   */
  hideFrom?: "md" | "min-[900px]";
}

export default function AppNavDrawer({
  open,
  onClose,
  user,
  isPro,
  authResolved = true,
  pathname,
  onSignOut,
  returnFocusRef,
  id = "mobile-nav-drawer",
  hideFrom = "md",
}: AppNavDrawerProps) {
  const drawerRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // Mobile drawer focus trapping, initial focus, Escape key to close, and body scroll lock
  useEffect(() => {
    if (!open) return;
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
        onClose();
        returnFocusRef?.current?.focus();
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
  }, [open, onClose, returnFocusRef]);

  const userInitial = user?.email ? user.email.slice(0, 1).toUpperCase() : "U";

  const rawName =
    (user?.user_metadata?.full_name as string) ||
    (user?.user_metadata?.name as string) ||
    (user?.email ? user.email.split("@")[0] : "Candidate");

  const displayName = rawName.charAt(0).toUpperCase() + rawName.slice(1);

  const close = () => {
    onClose();
    returnFocusRef?.current?.focus();
  };

  const hide = hideFrom === "md" ? "md:hidden" : "min-[900px]:hidden";

  return (
    <>
      {/* Backdrop: raised to z-[60] above CookieNotice z-50 */}
      <div
        role="presentation"
        onClick={close}
        className={`fixed inset-0 bg-[#0F172A]/60 z-[60] transition-opacity duration-300 ${hide} ${
          open ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
      />

      {/* Drawer: raised to z-[61] above backdrop z-[60] and CookieNotice z-50; scrollable on short screens */}
      <div
        ref={drawerRef}
        id={id}
        role="dialog"
        aria-label="Mobile Navigation"
        aria-modal="true"
        aria-hidden={!open}
        inert={(!open ? "" : undefined) as any}
        className={`fixed inset-y-0 left-0 z-[61] w-full max-w-[280px] bg-white h-full shadow-2xl flex flex-col justify-between p-5 transition-transform duration-300 ease-[cubic-bezier(0.2,0,0,1)] ${hide} overflow-y-auto overscroll-contain ${
          open ? "translate-x-0" : "-translate-x-full invisible pointer-events-none"
        }`}
      >
        <div className="space-y-4 min-h-0">
          {/* Header: Brand Logo + Close */}
          <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0]">
            <Link
              href="/"
              onClick={close}
              aria-label="Career Monke home"
              className="flex items-center min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
            >
              <BrandIcon variant="full" width={32} height={39} className="h-8 w-auto" />
            </Link>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={close}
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
                  onClick={close}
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
              onClick={close}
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
              <div className="flex items-center gap-3" data-ph-mask="">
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
                onClick={() => {
                  onClose();
                  void onSignOut();
                }}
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
                onClick={close}
                className="w-full min-h-[44px] rounded-full border border-[#CBD5E1] text-[#0F172A] hover:bg-[#F1F5F9] flex items-center justify-center font-medium text-[14px] transition-colors"
              >
                Log in
              </Link>
              <Link prefetch={false}
                href="/signup?next=%2Fjobs"
                onClick={close}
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
