"use client";

import React, { useState } from "react";
import Link from "next/link";
import { LogOut, Settings, User as UserIcon } from "lucide-react";
import { prefetchFor } from "./AppIconRail";
import type { User } from "@supabase/supabase-js";

/**
 * The signed-in account menu: who you are, Profile, Settings, Sign Out.
 *
 * Its trigger stays with the caller, because the app bar's avatar shows the name and a chevron while the
 * Radar globe's own header has a 38px circle and room for nothing else. The panel and its behaviour are the
 * same on both, which is what the owner asked for when the Radar header became the only header on /radar
 * (14 Dec): the avatar there must open the same account menu the white bar opened, not a copy of it.
 */
export interface AccountMenuProps {
  user?: User | null;
  pathname: string;
  onSignOut: () => void | Promise<void>;
  /** The button that opens the menu, rendered by the caller with its own look. */
  trigger: (state: { open: boolean; toggle: () => void }) => React.ReactNode;
  className?: string;
  /** Set on the wrapper, so a host can place the menu (the app bar hides it below md). */
  wrapperTestId?: string;
}

export default function AccountMenu({
  user,
  pathname,
  onSignOut,
  trigger,
  className = "",
  wrapperTestId,
}: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((prev) => !prev);

  const rawName =
    (user?.user_metadata?.full_name as string) ||
    (user?.user_metadata?.name as string) ||
    (user?.email ? user.email.split("@")[0] : "Candidate");

  const displayName = rawName.charAt(0).toUpperCase() + rawName.slice(1);

  return (
    <div className={`relative ${className}`.trim()} data-testid={wrapperTestId}>
      {trigger({ open, toggle })}

      {open && (
        <>
          <div className="fixed inset-0 z-40" role="presentation" onClick={() => setOpen(false)} />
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
                onClick={() => setOpen(false)}
                className="flex items-center gap-2.5 px-3 py-2 text-[13px] text-[#0F172A] hover:bg-[#EFF6FF] hover:text-[#2563EB] rounded-lg transition-colors font-medium"
              >
                <UserIcon className="w-4 h-4 text-[#475569]" />
                <span>Profile</span>
              </Link>
              <Link
                href="/settings"
                prefetch={prefetchFor("/settings", pathname)}
                onClick={() => setOpen(false)}
                className="flex items-center gap-2.5 px-3 py-2 text-[13px] text-[#0F172A] hover:bg-[#EFF6FF] hover:text-[#2563EB] rounded-lg transition-colors font-medium"
              >
                <Settings className="w-4 h-4 text-[#475569]" />
                <span>Settings</span>
              </Link>
              <div className="my-1 border-t border-[#F1F5F9]" />
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  void onSignOut();
                }}
                className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] text-[#DC2626] hover:bg-[#FEF2F2] rounded-lg transition-colors font-medium text-left cursor-pointer"
                // The Radar globe's design sets `color: inherit` on every button inside its root, which beat this
                // class there and left Sign Out white on a white panel. The inline colour is the same red, and it
                // cannot be overridden by an ancestor's element selector.
                style={{ color: "#DC2626" }}
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
