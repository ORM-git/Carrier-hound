"use client";

// The full-page upgrade screen the jobs feed shows on a locked card or filter tap.
//
// Owner, 15 Dec: it used to be its own design - small cramped plan cards, features in bordered boxes, a blue CTA -
// and it sat next to the tracker's lock screen, which is the one he wants everywhere. So the layout now comes from
// PaywallScreen, and this file keeps only what is specific to the feed: its copy, the return path, and the Sign Out
// control a signed-in reader already had here.
import React, { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { markIntentionalSignOut } from "@/lib/auth/sessionLoss";
import PaywallScreen from "./PaywallScreen";

interface ProUpgradeScreenProps {
  title?: string;
  subtitle?: string;
  /**
   * Same-site path to send the reader back to once a payment is confirmed (owner, 14 Dec: a reader who tapped a
   * job lands back on that job). Absent everywhere else, and the CTA is the plain /pricing link it has always been.
   */
  nextPath?: string;
  /**
   * Close the screen this surface drew, when it drew it in place. The jobs feed renders this on /jobs itself, where
   * backHref is the current URL; without this the back control is a link that changes nothing (main, 15 Dec).
   */
  onBack?: () => void;
}

export default function ProUpgradeScreen({
  title = "Unlock Career Monke Pro",
  subtitle = "Complete your membership to access full job details, and match scores.",
  nextPath,
  onBack,
}: ProUpgradeScreenProps) {
  // Sign Out only belongs on a screen a signed-in reader is looking at: a guest who taps a locked card gets this same
  // screen, and the button used to sit there with nothing to sign out of.
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let live = true;
    createClient()
      .auth.getSession()
      .then(({ data }: { data: { session: unknown } }) => {
        if (live) setSignedIn(Boolean(data.session));
      })
      .catch(() => {
        if (live) setSignedIn(false);
      });
    return () => {
      live = false;
    };
  }, []);

  const handleSignOut = async () => {
    try {
      const supabase = createClient();
      // The reader chose this, so the sign-in page must not report a lost session (row 300).
      markIntentionalSignOut();
      await supabase.auth.signOut();
      window.location.href = "/";
    } catch {}
  };

  return (
    <PaywallScreen
      title={title}
      subtitle={subtitle}
      nextPath={nextPath ? `/pricing?next=${encodeURIComponent(nextPath)}` : "/pricing"}
      onBack={onBack}
      testId="pro-upgrade-screen"
      idPrefix="cmUpgrade"
      extra={
        signedIn ? (
          <button type="button" className="back" onClick={handleSignOut} data-testid="pro-upgrade-sign-out">
            Sign Out
          </button>
        ) : null
      }
    />
  );
}
