"use client";

import { useCallback, useEffect, useState } from "react";
import { adminAuthHeaders } from "../adminAuthHeaders";
import { DataTable } from "../AdminDataView";

interface HiddenJob {
  id: string;
  title: string | null;
  company: string | null;
  hidden_at: string | null;
  hidden_reason: string | null;
  hidden_by: string | null;
}

interface ModerationBody {
  ok?: boolean;
  available: boolean;
  reason: string | null;
  jobs: HiddenJob[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Hide/unhide a job. The section reads the server's availability answer rather than guessing from an env flag: until
 * the jobs.hidden migration is applied the route answers available:false and this renders the reason instead of a form
 * that would fail on submit.
 */
export default function JobModerationSection() {
  const [body, setBody] = useState<ModerationBody | null>(null);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState("");
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const headers = await adminAuthHeaders();
      const res = await fetch("/api/admin/jobs/moderation?limit=50", { credentials: "same-origin", headers });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || `Request failed (${res.status})`);
      setBody(json as ModerationBody);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "The moderation list could not be loaded.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(hidden: boolean, id: string, why: string | null) {
    setActionError("");
    if (!UUID_RE.test(id.trim())) {
      setActionError("Paste the job's uuid first.");
      return;
    }
    setBusy(true);
    try {
      const headers = await adminAuthHeaders();
      const res = await fetch("/api/admin/jobs/moderation", {
        method: "POST",
        credentials: "same-origin",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ id: id.trim(), hidden, reason: why }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || `Request failed (${res.status})`);
      if (hidden) {
        setJobId("");
        setReason("");
      }
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "The job could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <div>
        <h2 className="text-sm font-bold text-slate-900">Hide / unhide a job</h2>
        <p className="text-xs text-slate-500">
          A hidden job leaves the public view, so it disappears from the feed, search, the radar and its detail page. The
          row stays in the table with who hid it and why.
        </p>
      </div>

      {loadError && (
        <p className="text-sm text-red-600" role="alert">
          {loadError}
        </p>
      )}

      {body && !body.available && (
        <p className="text-sm text-amber-700" role="status">
          Not available yet: {body.reason || "the job moderation migration has not been applied."} Hiding stays off until
          it is.
        </p>
      )}

      {body?.available && (
        <>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(true, jobId, reason);
            }}
          >
            <label className="text-xs text-slate-600">
              Job id
              <input
                className="mt-1 block w-72 rounded border px-3 py-2 text-sm"
                value={jobId}
                onChange={(e) => setJobId(e.target.value)}
                placeholder="uuid from the lookup above"
                aria-label="Job id to hide"
              />
            </label>
            <label className="text-xs text-slate-600">
              Reason
              <input
                className="mt-1 block w-72 rounded border px-3 py-2 text-sm"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={280}
                placeholder="spam, duplicate, expired listing"
                aria-label="Reason for hiding"
              />
            </label>
            <button className="rounded border px-3 py-2 text-sm" type="submit" disabled={busy}>
              {busy ? "Working..." : "Hide job"}
            </button>
          </form>

          {actionError && (
            <p className="text-sm text-red-600" role="alert">
              {actionError}
            </p>
          )}

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-600">Hidden now ({body.jobs.length})</h3>
            {body.jobs.length === 0 ? (
              <p className="py-2 text-sm text-slate-500">Nothing is hidden.</p>
            ) : (
              <>
                <DataTable rows={body.jobs as unknown as Record<string, unknown>[]} empty="Nothing is hidden." />
                <ul className="space-y-1">
                  {body.jobs.map((job) => (
                    <li key={job.id}>
                      <button
                        className="rounded border px-2 py-1 text-xs"
                        type="button"
                        disabled={busy}
                        onClick={() => void submit(false, job.id, null)}
                      >
                        Unhide {job.title || job.id}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
