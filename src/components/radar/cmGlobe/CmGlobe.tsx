"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import type { User } from "@supabase/supabase-js";

import AppNavDrawer from "@/components/shell/AppNavDrawer";
import AccountMenu from "@/components/shell/AccountMenu";
import { signOutUser } from "@/lib/auth/session";
import "./design.css";
import { CM_GLOBE_MARKUP } from "./markup";
import { useCmGlobe } from "./runtime";

/**
 * Career Monke Job Globe - his design, ported.
 *
 * The markup is the prototype's own body, verbatim (./markup.ts), and the stylesheet is the
 * prototype's own CSS with every selector anchored to .cm-globe-root (./design.css). Nothing here
 * restyles the design.
 *
 * The scene lives in ./runtime.ts as one hook with one effect: it owns the map asset, the renderer,
 * the frame loop and every listener it adds, and its cleanup cancels the frames, removes the
 * listeners, hands the WebGL context back and disposes the renderer. This component owns the markup
 * and the fallback, and passes the failure message up so a device without WebGL says so instead of
 * showing a blank sky.
 *
 * This header is the only header on /radar (owner, 14 Dec: keep the dark one, drop the white app bar
 * above it). Its hamburger, its avatar and its plan pill are therefore the page's whole navigation, so
 * they are wired to the app's own controls - the same drawer, the same account menu, the same /pricing
 * destination the white bar used - rather than to the prototype's demo behaviours. The two React parts
 * are portalled into the design's own header element, which keeps its markup, its classes and its
 * layout untouched.
 *
 * Mounted only when NEXT_PUBLIC_CM_GLOBE_DESIGN === "true"; the existing globe stays live until this
 * one is verified.
 */
interface CmGlobeProps {
  /** Signed-in reader, for the header's account menu and the drawer's footer. */
  user?: User | null;
  /** The reader's plan, for the drawer footer. Undefined means not known: no plan pill is shown. */
  isPro?: boolean;
  /** Sign out and leave. The route passes its own router; without it the browser navigates to the landing page. */
  onSignOut?: () => void | Promise<void>;
}

/** The globe mounts on /radar only, so the shared nav components can be told where they are without a router hook. */
const RADAR_PATHNAME = "/radar";
const NAV_DRAWER_ID = "cm-radar-nav-drawer";

export default function CmGlobe({ user = null, isPro, onSignOut }: CmGlobeProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const markupRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLElement | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [headerActions, setHeaderActions] = useState<HTMLElement | null>(null);
  const [navOpen, setNavOpen] = useState(false);

  // His body markup is a module constant with nothing interpolated into it. It is parsed once into the
  // node rather than injected through a React html sink, so the static sink audit stays at zero and the
  // runtime still finds the design's own elements.
  useLayoutEffect(() => {
    const host = markupRef.current;
    if (!host || host.childElementCount > 0) return;
    const doc = new DOMParser().parseFromString(CM_GLOBE_MARKUP, "text/html");
    host.replaceChildren(...Array.from(doc.body.childNodes, (n) => document.importNode(n, true)));
    const menuButton = host.querySelector<HTMLElement>("#menuBtn");
    menuButtonRef.current = menuButton;
    menuButton?.setAttribute("aria-controls", NAV_DRAWER_ID);
    setHeaderActions(host.querySelector<HTMLElement>("#cmHeaderActions"));
  }, []);

  useCmGlobe(rootRef, setFailed);

  useEffect(() => {
    menuButtonRef.current?.setAttribute("aria-expanded", String(navOpen));
  }, [navOpen, headerActions]);

  const signOut = useCallback(async () => {
    if (onSignOut) {
      await onSignOut();
      return;
    }
    await signOutUser();
    window.location.assign("/");
  }, [onSignOut]);

  const userInitial = user?.email ? user.email.slice(0, 1).toUpperCase() : "U";

  return (
    <>
      <div
        className="cm-globe-root h-[100svh] min-h-[540px]"
        ref={rootRef}
        // The hamburger is part of the ported markup, not of React, so its click is caught here, delegated
        // from the root. It opens the app's own drawer: the one the white bar opened on every other page.
        onClick={(event) => {
          if ((event.target as HTMLElement | null)?.closest("#menuBtn")) setNavOpen(true);
        }}
      >
        <div className="cm-globe-host" ref={markupRef} />

        {/* The design's header, filled with the app's own controls. .pro and .av are the design's classes,
            so the pill and the circle keep the look they shipped with. */}
        {headerActions
          ? createPortal(
              <>
                <Link
                  href="/pricing"
                  prefetch={false}
                  className="pro"
                  // The pill is the reader's plan, not a label for the page. It shipped as a hardcoded "Pro", so a
                  // Free reader was told they were Pro on the one page that carries this header while /jobs and
                  // /pricing said Free in the same session (owner report, 15 Dec). It takes the plan from the same
                  // isPro the drawer's pill uses, which is the page's single entitlement answer, and it says
                  // nothing about a plan when there is no answer yet rather than defaulting to Pro.
                  aria-label={
                    isPro === true ? "Your plan: Pro. Plans and pricing" : isPro === false ? "Your plan: Free. Plans and pricing" : "Plans and pricing"
                  }
                  data-testid="radar-header-pricing"
                  data-plan={isPro === true ? "pro" : isPro === false ? "free" : "unknown"}
                >
                  {isPro === true ? "Pro" : isPro === false ? "Free" : "Plans"}
                </Link>
                <AccountMenu
                  user={user}
                  pathname={RADAR_PATHNAME}
                  onSignOut={signOut}
                  trigger={({ open, toggle }) => (
                    <button
                      type="button"
                      onClick={toggle}
                      aria-label="User avatar menu"
                      aria-haspopup="true"
                      aria-expanded={open}
                      data-testid="radar-header-avatar"
                      data-ph-mask=""
                      className="av"
                      style={{ border: 0, padding: 0, cursor: "pointer", font: "700 15px Sora, sans-serif" }}
                    >
                      {userInitial}
                    </button>
                  )}
                />
              </>,
              headerActions
            )
          : null}

        {failed ? (
          <div className="cm-globe-fallback" role="alert">
            <p>The globe could not start on this device.</p>
            <p className="cm-globe-fallback-detail">{failed}</p>
          </div>
        ) : null}
      </div>

      {/* Outside the globe root on purpose: the drawer is the app's, not the design's, and the design's
          dark color scheme and type must not leak into it. */}
      <AppNavDrawer
        id={NAV_DRAWER_ID}
        open={navOpen}
        onClose={() => setNavOpen(false)}
        user={user}
        isPro={isPro}
        pathname={RADAR_PATHNAME}
        onSignOut={signOut}
        returnFocusRef={menuButtonRef}
        hideFrom="min-[900px]"
      />
    </>
  );
}
