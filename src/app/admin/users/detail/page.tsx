"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import UserActions from "./UserActions";

type Row = Record<string, unknown>;
interface Section { status: "ok" | "unavailable"; count: number; rows: Row[]; error?: string; unavailableColumns?: string[] }
interface Detail {
  user: Row | null;
  sections: Record<string, Section>;
  resumePresence?: { state: "confirmed" | "unconfirmed" | "none"; source: "candidate_profile" | "onboarding_upload" | null };
  journey: Array<{ at: string; path: string; tab: string; kind: string; detail: string | null; confidence: string; sessionGapMinutes: number | null }>;
  jobViews: Array<{ at: string; path: string; jobId: string | null; title: string | null; company: string | null }>;
  notStored: string[];
}

const LABELS: Record<string, string> = {
  profile: "Profile", preferences: "Preferences / onboarding", candidateProfile: "Candidate profile (resume summary)", subscription: "Subscription",
  payments: "Payment orders", addonCredits: "Add-on credits", pageViews: "Page views (identified)", userEvents: "Tracked events (impressions, logins, filters, searches, clicks)", funnelEvents: "Funnel events", applications: "Applications (tracker)",
  savedJobs: "Saved jobs", resumes: "Resume files (metadata)", onboardingResume: "Onboarding resume upload (metadata)", onboardingResumeParse: "Onboarding resume parse (status only)", tailoredResumes: "Generated resume records (titles only)",
  aiGenerations: "Generation records", planUsage: "Plan usage", digests: "Daily digests", consents: "Consents", errors: "Errors", blocked: "Blocked status",
};

const ist = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: false }) : v == null ? "" : String(v));
const cell = (v: unknown) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : /^\d{4}-\d\d-\d\dT/.test(String(v)) ? ist(v) : String(v));

async function authHeader(): Promise<Record<string, string>> {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("sb-") && key.includes("-auth-token")) {
        const parsed = JSON.parse(localStorage.getItem(key) || "{}");
        const token = parsed?.access_token || (Array.isArray(parsed) ? parsed[0] : null);
        if (token) return { Authorization: `Bearer ${token}` };
      }
    }
  } catch { /* fall through */ }
  return {};
}

function Table({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500 py-2">No rows.</p>;
  const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-xs">
        <thead><tr className="text-left text-slate-500 border-b border-slate-200">{cols.map((c) => <th key={c} className="px-2 py-1.5 font-semibold whitespace-nowrap">{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i} className="border-b border-slate-100 align-top">{cols.map((c) => <td key={c} className="px-2 py-1.5 text-slate-700 max-w-xs break-words">{cell(r[c])}</td>)}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function UserDetailInner() {
  const userId = useSearchParams()?.get("userId") ?? "";
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(`/api/admin/users/detail?userId=${encodeURIComponent(userId)}`, { headers: await authHeader() });
        const body = await res.json();
        if (!live) return;
        if (body.ok) setData(body as Detail); else setError(body.error || "Failed to load");
      } catch { if (live) setError("Failed to load"); }
      finally { if (live) setLoading(false); }
    })();
    return () => { live = false; };
  }, [userId]);

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <Link href="/admin/users" className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft className="w-4 h-4" />All users</Link>
      {loading && <p className="text-sm text-slate-500">Loading full record...</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
      {data && (
        <>
          <section className="bg-white border border-slate-200 rounded-lg p-4">
            <h1 className="text-lg font-bold text-slate-900">{String(data.user?.email ?? "Auth record unavailable")}</h1>
            <p className="text-xs text-slate-500 font-mono">{userId}</p>
            {typeof data.user?.email === "string" && <UserActions userId={userId} email={data.user.email} />}
            {data.user && <div className="mt-3"><Table rows={[Object.fromEntries(Object.entries(data.user).filter(([k]) => k !== "id"))]} /></div>}
            {data.resumePresence && (
              <p className="mt-2 text-xs text-slate-700" data-testid="admin-resume-presence">
                Resume: {data.resumePresence.state === "confirmed"
                  ? data.resumePresence.source === "onboarding_upload"
                    ? "uploaded at onboarding and parsed. This account has no candidate profile row, so the candidate profile section below is empty by design."
                    : "confirmed candidate profile."
                  : data.resumePresence.state === "unconfirmed"
                    ? "a file is on record but was not usable. See the onboarding resume sections below."
                    : "none on record."}
              </p>
            )}
            <p className="mt-2 text-xs text-slate-500">Times shown in IST. This view was written to the admin audit log.</p>
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-4">
            <h2 className="text-base font-bold text-slate-900 mb-1">Journey (oldest first)</h2>
            <p className="text-xs text-slate-500 mb-3">
              certain = stored with this user&apos;s id. probable_same_device = anonymous visit from the same network and device as an identified view, so it can be before login, but may also be someone else on that network.
            </p>
            <Table rows={data.journey.map((s) => ({ time_ist: s.at, tab: s.tab, path: s.path, what: s.kind, detail: s.detail, confidence: s.confidence, minutes_since_previous: s.sessionGapMinutes }))} />
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-4">
            <h2 className="text-base font-bold text-slate-900 mb-3">Job pages opened ({data.jobViews.length})</h2>
            <Table rows={data.jobViews.map((v) => ({ time_ist: v.at, title: v.title, company: v.company, job_id: v.jobId }))} />
          </section>

          {Object.entries(data.sections).map(([key, sec]) => (
            <section key={key} className="bg-white border border-slate-200 rounded-lg p-4">
              <h2 className="text-base font-bold text-slate-900 mb-2">{LABELS[key] ?? key} <span className="text-xs font-normal text-slate-500">({sec.count})</span></h2>
              {sec.status === "unavailable" ? <p className="text-sm text-amber-700">Not available in this environment: {sec.error}</p> : <Table rows={sec.rows} />}
              {sec.unavailableColumns?.length ? <p className="text-xs text-slate-500">This database has no {sec.unavailableColumns.join(", ")} column{sec.unavailableColumns.length > 1 ? "s" : ""}, so those fields are not shown.</p> : null}
            </section>
          ))}

          <section className="bg-amber-50 border border-amber-200 rounded-lg p-4">
            <h2 className="text-sm font-bold text-amber-900 mb-1">Not stored by the app</h2>
            <ul className="list-disc ml-5 text-xs text-amber-900 space-y-0.5">{data.notStored.map((n) => <li key={n}>{n}</li>)}</ul>
          </section>
        </>
      )}
    </main>
  );
}

export default function AdminUserDetailPage() {
  return <Suspense fallback={<p className="p-8 text-sm text-slate-500">Loading...</p>}><UserDetailInner /></Suspense>;
}
