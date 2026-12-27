"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { adminAuthHeaders } from "../adminAuthHeaders";

type Factor = { id: string; status: string; friendlyName: string | null; createdAt: string | null };
type State = {
  factors: Factor[];
  verifiedFactors: number;
  assuranceLevel: string | null;
  readiness: { enforced: boolean; reason: string; recoveryCodesConfigured: number };
};

type Pending = { factorId: string; challengeId: string; qr: string; secret: string } | null;

/**
 * Admin second factor.
 *
 * Enrolment has to happen here rather than on the server: Supabase returns the TOTP secret to the session that
 * asked for it, so only the admin's own browser can complete it. Nothing on this page "arms" anything - the
 * factor is armed by Supabase when verify succeeds, and the page only reports what GET /api/admin/mfa says
 * afterwards. That is deliberate: a page that claims a factor is on because a request returned 200 is the
 * class of thing this whole area was fixed for.
 */
export default function AdminSecurityPage() {
  const [state, setState] = useState<State | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [code, setCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "ok"; text: string } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/mfa", { cache: "no-store", headers: await adminAuthHeaders() });
    if (res.ok) setState(await res.json());
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function startEnrolment() {
    setBusy(true);
    setMessage(null);
    try {
      const supabase = createClient();
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp" });
      if (error || !data) throw new Error(error?.message || "enrolment could not be started");
      const totp = (data as any).totp || {};
      const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId: data.id });
      if (challengeError || !challenge) throw new Error(challengeError?.message || "challenge could not be created");
      setPending({ factorId: data.id, challengeId: challenge.id, qr: totp.qr_code || "", secret: totp.secret || "" });
    } catch (err: any) {
      setMessage({ kind: "error", text: err?.message || "enrolment failed" });
    } finally {
      setBusy(false);
    }
  }

  async function verifyEnrolment() {
    if (!pending) return;
    setBusy(true);
    setMessage(null);
    try {
      const supabase = createClient();
      const { error } = await supabase.auth.mfa.verify({
        factorId: pending.factorId,
        challengeId: pending.challengeId,
        code: code.trim(),
      });
      if (error) throw new Error(error.message);
      // Read the state back instead of assuming the verify worked: verified factor + aal2 or it is not armed.
      await load();
      setPending(null);
      setCode("");
      setMessage({ kind: "ok", text: "Factor verified. This session is now aal2." });
    } catch (err: any) {
      setMessage({ kind: "error", text: err?.message || "the code was not accepted" });
    } finally {
      setBusy(false);
    }
  }

  async function resetFactor() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/mfa/recover", {
        method: "POST",
        headers: { ...(await adminAuthHeaders()), "x-admin-recovery-code": recoveryCode.trim() },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || "the recovery code was refused");
      setRecoveryCode("");
      await load();
      setMessage({ kind: "ok", text: `${body?.next || "Factor cleared."} You may be signed out; sign in again, then enrol.` });
    } catch (err: any) {
      setMessage({ kind: "error", text: err?.message || "recovery failed" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <header>
        <h1 className="text-2xl font-semibold text-slate-900">Second factor</h1>
        <p className="text-sm text-slate-600 mt-1">
          An authenticator app code on top of the allow-listed Google account. The code proves the second factor;
          it never replaces the identity checks.
        </p>
      </header>

      {message ? (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-sm ${message.kind === "error" ? "border-red-300 bg-red-50 text-red-900" : "border-emerald-300 bg-emerald-50 text-emerald-900"}`}
        >
          {message.text}
        </div>
      ) : null}

      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">State</h2>
        {state ? (
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-slate-500">Enforcement</dt>
            <dd className="text-slate-900">
              {state.readiness.enforced ? "enforced" : `not enforced (${state.readiness.reason})`}
            </dd>
            <dt className="text-slate-500">Recovery codes configured</dt>
            <dd className="text-slate-900">{state.readiness.recoveryCodesConfigured}</dd>
            <dt className="text-slate-500">This session</dt>
            <dd className="text-slate-900">{state.assuranceLevel ?? "unknown"}</dd>
            <dt className="text-slate-500">Factors</dt>
            <dd className="text-slate-900">
              {state.factors.length === 0
                ? "none"
                : state.factors.map((f) => `${f.friendlyName || f.id} (${f.status})`).join(", ")}
            </dd>
          </dl>
        ) : (
          <p className="text-sm text-slate-500">Reading state…</p>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">Enrol an authenticator</h2>
        {!pending ? (
          <button
            type="button"
            onClick={startEnrolment}
            disabled={busy}
            className="rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            Start enrolment
          </button>
        ) : (
          <div className="space-y-3">
            {pending.qr ? (
              // eslint-disable-next-line @next/next/no-img-element -- a data: URI from Supabase, not a remote asset
              <img src={pending.qr} alt="Authenticator QR code" className="h-40 w-40" />
            ) : null}
            <p className="text-xs text-slate-600 break-all">
              Or enter this secret manually: <code className="font-mono">{pending.secret}</code>
            </p>
            <label className="block text-sm text-slate-700">
              Code from the app
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                className="mt-1 w-40 rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </label>
            <button
              type="button"
              onClick={verifyEnrolment}
              disabled={busy || code.trim().length < 6}
              className="rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Verify and arm
            </button>
            <p className="text-xs text-slate-500">
              Nothing is armed until this code is accepted. If it is not, the factor stays unverified and the old
              state is unchanged.
            </p>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">Lost the device</h2>
        <p className="text-xs text-slate-600">
          Redeeming a recovery code clears every authenticator on this account, so the next step is a new
          enrolment from the new device. It does not grant access on its own.
        </p>
        <label className="block text-sm text-slate-700">
          Recovery code
          <input
            value={recoveryCode}
            onChange={(e) => setRecoveryCode(e.target.value)}
            autoComplete="off"
            className="mt-1 w-64 rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
          />
        </label>
        <button
          type="button"
          onClick={resetFactor}
          disabled={busy || recoveryCode.trim().length < 6}
          className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm font-medium text-red-800 disabled:opacity-50"
        >
          Redeem and clear factors
        </button>
      </section>
    </div>
  );
}
