"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AdminNav from "./AdminNav";
import { adminAuthHeaders } from "./adminAuthHeaders";

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [adminEmail, setAdminEmail] = useState<string>("");
  // Set when the second factor is switched on but cannot be enforced (see secondFactorReadiness). The
  // panel says so in the open: a lock that is not locked must not look like one.
  const [mfaNotice, setMfaNotice] = useState<string>("");
  const [isAuthorized, setIsAuthorized] = useState<boolean>(false);
  const [checking, setChecking] = useState<boolean>(true);

  useEffect(() => {
    let isMounted = true;

    async function checkAuth() {
      // The allow-list is server-only, so the shell asks for the verdict instead of importing it.
      // The answer is this admin's own address, never the list.
      //
      // The Bearer header is not optional here. The server accepts the session cookie too, but the
      // cookie copy of the access token can be stale, and an expired cookie answers this call with
      // 403 - which used to bounce a signed-in admin to "/" with no message. adminAuthHeaders()
      // refreshes the token through getSession() first, exactly as every other admin page does.
      try {
        const res = await fetch("/api/admin/me", {
          cache: "no-store",
          credentials: "same-origin",
          headers: await adminAuthHeaders(),
        });
        const body = res.ok ? await res.json().catch(() => null) : null;
        if (!body?.isAdmin) {
          if (typeof window !== "undefined") {
            window.location.replace("/");
          } else {
            router.replace("/");
          }
          return;
        }

        if (isMounted) {
          setAdminEmail(typeof body.email === "string" ? body.email : "");
          const mfa = body?.mfa;
          setMfaNotice(
            mfa && mfa.enforced === false && mfa.reason !== "flag_off"
              ? `Second factor is switched on but NOT ENFORCED: ${mfa.reason === "not_enough_codes" ? `${mfa.recoveryCodesConfigured} of ${mfa.minRecoveryCodes} recovery codes configured` : "the configured recovery codes have expired"}. Admin requests are being admitted without a second factor.`
              : ""
          );
          setIsAuthorized(true);
          setChecking(false);
        }
      } catch (_) {
        if (typeof window !== "undefined") {
          window.location.replace("/");
        } else {
          router.replace("/");
        }
      }
    }

    checkAuth();

    return () => {
      isMounted = false;
    };
  }, [router]);

  // While checking or if unauthorized, render minimal clean blank state
  if (checking || !isAuthorized) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-slate-300 border-t-slate-800 rounded-full animate-spin" />
          <span className="text-xs text-slate-500 font-mono">Verifying authorization...</span>
        </div>
      </div>
    );
  }

  return (
    // Session replay: the admin console renders other people's accounts (emails, payments, journeys), so the whole
    // surface is blocked rather than masked - a replay of it can only ever be a liability. See REPLAY_BLOCK_SELECTOR.
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col font-sans" data-ph-block="">
      {/* Admin Top Navigation Header */}
      <AdminNav adminEmail={adminEmail} />

      {/* Main Admin Content Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {mfaNotice ? (
          <div
            role="alert"
            className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            <span className="font-semibold">Security: </span>
            {mfaNotice}
          </div>
        ) : null}
        {children}
      </main>

      {/* Admin Footer */}
      <footer className="border-t border-slate-200 bg-white py-4 text-center text-xs text-slate-500 space-y-1">
        <div>Career Monke Internal Admin Console • Restricted to {adminEmail}</div>
        <div className="text-[11px] text-slate-400">© 2026 Olive Ridley Media Private Limited. All rights reserved.</div>
      </footer>
    </div>
  );
}
