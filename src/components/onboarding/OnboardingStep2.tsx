"use client";

import React, { useEffect, useRef, useState } from "react";
import BrandIcon from "@/components/BrandIcon";
import { ArrowLeft, FileText, CheckCircle2, AlertCircle, Upload, Loader2, Check, FileCheck, LogOut } from "lucide-react";
import { toast } from "react-toastify";
import { trackFunnelEvent } from "@/lib/analytics/funnel";
import { isOnboardingStep2EnabledClient } from "@/config/onboarding";
import { validateAndNormalizeLinkedInUrl } from "@/lib/onboarding/step2";
import { resumeUploadCompleted, resumeUploadFailed, resumeUploadStarted } from "@/lib/analytics/resumeUploadEvents";
import { RESUME_MIME } from "@/lib/onboarding/step2Resume";
import { resolveResumePick } from "@/lib/onboarding/resumePick";
import OnboardingProcessingScreen from "./OnboardingProcessingScreen";

interface OnboardingStep2Props {
  onBack: () => void;
  onFinish: () => void;
  isSaving: boolean;
  authToken?: string;
  onLogout?: () => void;
  initialResumeName?: string | null;
  initialResumeParse?: ResumeParseSummary | null;
  initialUploading?: boolean;
  onResumeSaved?: (fileName: string, parse: ResumeParseSummary | null) => void;
  initialLinkedinUrl?: string | null;
  onLinkedinSaved?: (url: string) => void;
  /** Typed (possibly unsaved) LinkedIn URL kept by the page so Back does not lose it. */
  linkedinDraft?: string | null;
  onLinkedinDraftChange?: (value: string) => void;
  initialResumeFile?: File | null;
  onResumeFileSaved?: (file: File) => void;
}

const ACCEPT = `.pdf,.docx,${RESUME_MIME.pdf},${RESUME_MIME.docx}`;

/** `parse` from POST /api/onboarding/resume (summary of the user's own parsed profile). */
export interface ResumeParseSummary {
  status: "parsed" | "failed" | "unavailable";
  reason?: "no_text" | "scanned_pdf" | "parse_error" | "not_a_resume" | "garbled_text" | "not_stored" | null;
  source?: string | null;
  jobTitle?: string | null;
  skillsCount?: number;
  topSkills?: string[];
  yearsOfExperience?: number | null;
}

/** One line under "Resume saved" describing what we read. Exported for tests. */
export function describeResumeParse(p: ResumeParseSummary | null | undefined): string | null {
  if (!p) return null;
  if (p.status === "parsed") {
    const bits: string[] = [];
    if (p.jobTitle) bits.push(p.jobTitle);
    if (p.skillsCount) bits.push(`${p.skillsCount} skill${p.skillsCount === 1 ? "" : "s"}`);
    if (typeof p.yearsOfExperience === "number" && p.yearsOfExperience > 0) {
      bits.push(`${p.yearsOfExperience} yrs experience`);
    }
    return bits.length > 0
      ? `We read ${bits.join(" · ")}. We'll use this to rank your recommended jobs.`
      : "We'll use your resume to rank your recommended jobs.";
  }
  if (p.status === "failed") {
    /* Three different failures, three different sentences. "We couldn't read details from this file" was shown for all
       of them, so a reader who uploaded an application form was told the parse had failed at a file we read perfectly,
       and had nothing to do next (measured 19 Dec 2026). Each reason now says what was actually found. */
    if (p.reason === "scanned_pdf") {
      // The step no longer lets a reader continue past an unreadable file, so this sentence must not promise one:
      // "you can continue; recommendations will use your preferences" was true when the resume was optional.
      return "We couldn't read text from this file (it looks like a scanned image). Upload a PDF or DOCX we can read - a scan has no text in it, so export it from the original document.";
    }
    if (p.reason === "not_a_resume") {
      // A genuine resume the rules cannot read lands in this state too, so the sentence has to leave that reader a way
      // forward instead of telling them their CV is not a CV.
      return "This file doesn't look like a resume - we couldn't find job titles, skills or dates in it. Your file is saved. If it is a resume, re-export it and upload it again.";
    }
    if (p.reason === "garbled_text") {
      return "We could read this file but not make words of it - it looks like a font or encoding problem. Re-export it as a PDF and upload it again; your file is saved either way.";
    }
    return "We couldn't read this file, so it can't build your matches yet. Upload a PDF or DOCX we can read - if it came from another app, re-export it first.";
  }
  // "unavailable" used to render as nothing at all, which looked exactly like a resume that had been read and used.
  // Say which half failed instead: the file is stored either way, the ranking input is not.
  if (p.reason === "not_stored") {
    return "Your resume is saved, but we couldn't save what we read from it. Recommendations will use your preferences for now.";
  }
  return "We couldn't read your resume for recommendations this time. Your file is saved, and recommendations will use your preferences for now.";
}

function LinkedInIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M19 0h-14c-2.761 0-5 2.239-5 5v14c0 2.761 2.239 5 5 5h14c2.762 0 5-2.239 5-5v-14c0-2.761-2.238-5-5-5zm-11 19h-3v-11h3v11zm-1.5-12.268c-.966 0-1.75-.79-1.75-1.764s.784-1.764 1.75-1.764 1.75.79 1.75 1.764-.783 1.764-1.75 1.764zm13.5 12.268h-3v-5.604c0-3.368-4-3.113-4 0v5.604h-3v-11h3v1.765c1.396-2.586 7-2.777 7 2.476v6.759z" />
    </svg>
  );
}

function SkipLink({ onClick, label, testId }: { onClick: () => void; label: string; testId: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      aria-label={label}
      className="text-xs font-semibold text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 underline underline-offset-2"
    >
      Skip
    </button>
  );
}

export default function OnboardingStep2({
  onBack,
  onFinish: requestFinish,
  isSaving,
  authToken,
  onLogout,
  initialResumeName = null,
  initialResumeParse = null,
  initialUploading = false,
  onResumeSaved,
  initialLinkedinUrl = null,
  onLinkedinSaved,
  linkedinDraft = null,
  onLinkedinDraftChange,
  initialResumeFile = null,
  onResumeFileSaved,
}: OnboardingStep2Props) {
  const isFeatureEnabled = isOnboardingStep2EnabledClient();

  const [linkedinInput, setLinkedinInput] = useState(linkedinDraft ?? initialLinkedinUrl ?? "");
  // A draft that differs from the saved URL is shown but not reported as saved.
  const [linkedinSaved, setLinkedinSaved] = useState(
    Boolean(initialLinkedinUrl) && (linkedinDraft === null || linkedinDraft === initialLinkedinUrl)
  );
  const [linkedinEverSaved, setLinkedinEverSaved] = useState(Boolean(initialLinkedinUrl));
  const [showLinkedinHelp, setShowLinkedinHelp] = useState(false);
  const [resumeFile, setResumeFile] = useState<File | null>(initialResumeFile);
  const [linkedinSkipped, setLinkedinSkipped] = useState(false);
  const [linkedinSaving, setLinkedinSaving] = useState(false);
  const [linkedinError, setLinkedinError] = useState<string | null>(null);

  const [resumeName, setResumeName] = useState<string | null>(initialResumeName);
  const [resumeParse, setResumeParse] = useState<ResumeParseSummary | null>(initialResumeParse);
  // Resume is mandatory (owner, 14 Dec: the score and the feed are wrong without one), so the resume card has no
  // skip control and the step cannot be left without a resume. LinkedIn stays optional.
  // Owner, 14 Dec: "Skip resume and LinkedIn upload = trigger popup 'Are you sure? ...'". Nothing saved yet is the
  // skip path, so it asks before it leaves the step. The copy is his, minus the "AI match" framing he approved
  // dropping on 14 Dec: matching here is rule-based, and the launch-scope guard keeps "AI" off product pages.
  // Why the step will not finish. Two different sentences, because they are two different problems: no file at all,
  // and a file we could not read. The second one used to pass straight through - the step only checked that a name was
  // on record - so an unreadable upload produced a "Resume saved" line and a finished account with nothing to score.
  const [resumeBlocked, setResumeBlocked] = useState<"missing" | "unreadable" | null>(null);
  const resumeUnreadable = resumeParse?.status === "failed";
  const [resumeUploading, setResumeUploading] = useState(initialUploading);
  const [pendingUploadName, setPendingUploadName] = useState<string | null>(
    initialUploading ? (initialResumeName || "Alex_Morgan_Resume_2026.pdf") : null
  );
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const mobileFileInputRef = useRef<HTMLInputElement>(null);
  const activeUploadRef = useRef<number>(0);

  const handleSaveLinkedIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (linkedinSaving) return; // Enter submits the form even while the Save button is disabled
    const check = validateAndNormalizeLinkedInUrl(linkedinInput);
    if (!check.valid || !check.normalizedUrl) {
      setLinkedinError(check.error || "Invalid LinkedIn URL.");
      return;
    }
    if (!authToken) {
      setLinkedinError("Your session expired. Please sign in again, or skip for now.");
      return;
    }
    setLinkedinSaving(true);
    setLinkedinError(null);
    try {
      const res = await fetch("/api/onboarding/linkedin", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({ linkedinUrl: check.normalizedUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Couldn't save your LinkedIn URL.");
      const savedUrl = data.linkedinUrl || check.normalizedUrl;
      setLinkedinInput(savedUrl);
      onLinkedinDraftChange?.(savedUrl);
      setLinkedinSaved(true);
      setLinkedinEverSaved(true);
      onLinkedinSaved?.(savedUrl);
      toast.success("LinkedIn URL saved");
    } catch (err: any) {
      setLinkedinError(err?.message || "Couldn't save your LinkedIn URL.");
    } finally {
      setLinkedinSaving(false);
    }
  };

  // The File a change event hands over is not always readable yet: a pick staged in two steps arrives as an empty
  // placeholder that the browser replaces a moment later, with no second change event. Reading `file.size` once and
  // returning early called that file empty, said so to the reader, and never sent it. So resolve the bytes first (the
  // wait only happens when the pick is not readable yet) and upload the bytes we resolved.
  // One entry per picked file: a change event, a re-pick of the same file and a retry all arrive here.
  const reportedPicksRef = useRef<Set<string>>(new Set());
  const uploadResume = async (picked: File | null, input: HTMLInputElement | null) => {
    setResumeError(null);
    // The name and the session are known without reading anything, so they still answer immediately.
    const named = picked ?? (input?.files && input.files.length > 0 ? input.files[0] : null);
    if (named) {
      const ext = named.name.toLowerCase().split(".").pop();
      if (!(ext === "pdf" || ext === "docx")) {
        setResumeError("Please upload a PDF or DOCX file.");
        return;
      }
    }
    if (!authToken) {
      setResumeError("Your session expired. Please sign in again, or skip for now.");
      return;
    }

    // Concurrency & stale response guard
    const reqId = ++activeUploadRef.current;
    setPendingUploadName(picked?.name ?? null);
    setResumeUploading(true);

    // Declared out here because a `const` inside the try block is not in scope in catch, and the gate below has to
    // know whether this pick reported a start.
    let reported = false;
    try {
      const resolved = await resolveResumePick(picked, input);
      if (reqId !== activeUploadRef.current) return;
      // A dismissed picker hands over nothing: that is not an error to show.
      if (resolved.status === "none") return;
      if (resolved.status === "error") {
        setResumeError(resolved.error);
        return;
      }
      const file = resolved.file;
      reported = resumeUploadStarted(file, "onboarding", reportedPicksRef.current);
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/onboarding/resume", {
        method: "POST",
        headers: { Authorization: `Bearer ${authToken}` },
        body: form,
      });

      // Discard if newer upload was initiated
      if (reqId !== activeUploadRef.current) return;

      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Couldn't upload your resume.");

      const finalName = data.fileName || file.name;
      const finalParse = data?.parse && typeof data.parse === "object" ? (data.parse as ResumeParseSummary) : null;
      setResumeName(finalName);
      setResumeParse(finalParse);
      onResumeSaved?.(finalName, finalParse);
      setResumeFile(file);
      onResumeFileSaved?.(file);
      // Record the result, not just the intent: the funnel has an "onboarding_started" and an
      // "onboarding_completed" and nothing in between, so nothing could tell a reader blocked at this step from one
      // who walked away. Gated on `reported`, the same guard the completion below uses, so the table and PostHog
      // agree; `parsed_ok` is the parse the upload call already answered with, not a guess made here.
      if (reported) {
        trackFunnelEvent("onboarding_resume_upload", {
          path: "/onboarding",
          metadata: { surface: "onboarding", parsed_ok: Boolean(finalParse) },
        });
      }
      toast.success("Resume saved");
      // parsed_ok is the parse the upload call already answered with, not a guess made here.
      if (reported) resumeUploadCompleted(Boolean(finalParse), "onboarding");
    } catch (err: any) {
      if (reqId === activeUploadRef.current) {
        const reason = err?.message || "Couldn't upload your resume.";
        setResumeError(reason);
        // Gated on `reported`, like the completion above: a re-pick of the same file is not a second upload cycle, so
        // it must not report a terminal event for a cycle the funnel never saw begin. Without this a failure can
        // outnumber a start, and a funnel number that can do that is one nobody trusts.
        if (reported) resumeUploadFailed(reason, picked?.type || named?.type || "", "onboarding");
        // The same result into funnel_events, on the same guard. `reason` is a coarse code and never the server's
        // sentence: this metadata is stored, and an error string is the one place a reader's own filename or path
        // could leak into an analytics row. "empty_file" is what the live upload defect produces, so it is worth
        // telling apart from a transport failure.
        if (reported) {
          trackFunnelEvent("onboarding_resume_upload", {
            path: "/onboarding",
            metadata: {
              surface: "onboarding",
              parsed_ok: false,
              reason: /empty/i.test(reason) ? "empty_file" : "upload_error",
            },
          });
        }
      }
    } finally {
      if (reqId === activeUploadRef.current) {
        setResumeUploading(false);
        setPendingUploadName(null);
        if (fileInputRef.current) fileInputRef.current.value = "";
        if (mobileFileInputRef.current) mobileFileInputRef.current.value = "";
      }
    }
  };

  const openPicker = () => {
    if (!resumeUploading) fileInputRef.current?.click();
  };

  const openMobilePicker = () => {
    if (!resumeUploading) mobileFileInputRef.current?.click();
  };

  // View/Download link to the file uploaded in this session (an object URL; nothing is fetched from the server).
  const [resumeFileUrl, setResumeFileUrl] = useState<string | null>(null);
  useEffect(() => {
    // No object-URL support (some embedded browsers, test DOMs): View/Download are simply not offered.
    if (!resumeFile || typeof URL.createObjectURL !== "function") {
      setResumeFileUrl(null);
      return;
    }
    const url = URL.createObjectURL(resumeFile);
    setResumeFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [resumeFile]);

  // The one way out of the step. Guarded here rather than only in handleFinish, because a pick is now read before it
  // is posted and any control added to this step later (a paid-reader escape, for instance) must not finish past an
  // upload that is still resolving. Nothing changes for the existing paths: handleFinish already refused while busy.
  const onFinish = () => {
    if (isSaving || resumeUploading || linkedinSaving) return;
    requestFinish();
  };

  const handleFinish = () => {
    if (isSaving || resumeUploading || linkedinSaving) return;
    // A resume is required, so this explains why instead of letting the reader past. With the flag OFF there is no
    // upload control at all, so there is nothing to require. A file on record that the parser could not read is not a
    // resume: it yields no skills, no title and no experience, which is exactly what the feed scores.
    if (isFeatureEnabled && (!resumeName || resumeUnreadable)) {
      setResumeBlocked(!resumeName ? "missing" : "unreadable");
      return;
    }
    onFinish();
  };

  // The requirement is answered by uploading, so the dialog hands the reader straight to the picker.
  const startResumeUpload = () => {
    setResumeBlocked(null);
    if (typeof window !== "undefined" && window.matchMedia?.("(min-width: 1024px)").matches) openPicker();
    else openMobilePicker();
  };

  const mobileCardClass =
    "bg-white dark:bg-zinc-900/90 border border-zinc-200 dark:border-zinc-800 rounded-3xl p-5 sm:p-6 md:p-7 shadow-sm md:shadow-md space-y-4 md:flex md:flex-col md:justify-between md:h-full";

  // Mobile Profile cards (flag ON): compact, centered, like the reference Profile screen.
  const profileCardClass =
    "bg-white dark:bg-zinc-900/90 border border-zinc-200 dark:border-zinc-800 rounded-3xl p-4 shadow-sm space-y-3 text-center";

  const cardClass =
    "bg-white dark:bg-zinc-900/90 border border-zinc-200 dark:border-zinc-800 rounded-3xl p-5 sm:p-6 md:p-7 shadow-xs space-y-4 flex flex-col justify-between";

  return (
    <>
      {/* ============================================================
          MOBILE / TABLET (<1024px): main-branch markup, unchanged.
          ============================================================ */}
      <div className="lg:hidden w-full max-w-lg md:max-w-2xl lg:max-w-4xl mx-auto flex flex-col pb-[max(7rem,5em)] md:pb-12 pt-3 md:pt-8 px-4 sm:px-6 md:px-8 [&_*]:scroll-mb-[calc(8rem_+_var(--cm-cookie-notice-height,0px))] md:[&_*]:scroll-mb-0">
        {/* Profile-style header: back control + title */}
        <div className="relative flex items-center justify-center min-h-[44px] mb-2 md:mb-6">
          <button
            type="button"
            onClick={onBack}
            disabled={isSaving || resumeUploading || linkedinSaving}
            aria-label="Back to preferences"
            data-testid="btn-step2-back-mobile"
            className="absolute left-0 w-11 h-11 -ml-2 inline-flex items-center justify-center rounded-full text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0082FF]"
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
          </button>
          <h2 className="text-lg font-bold text-zinc-900 dark:text-zinc-100">Profile</h2>
        </div>
        {/* Step instruction (neutral copy; the former assistant persona header was removed by owner decision) */}
        <p className="mb-3 md:mb-8 text-sm md:text-lg font-semibold text-zinc-900 dark:text-zinc-100 leading-snug">
          {isFeatureEnabled
            ? "Add your resume to continue. Your LinkedIn profile is optional and you can add it later."
            : "Profile extras are coming soon. Skip ahead to your recommendations."}
        </p>

        {!isFeatureEnabled ? (
          <div className="space-y-4 md:space-y-0 md:grid md:grid-cols-2 md:gap-6 md:items-stretch">
            {[
              { title: "LinkedIn profile", icon: <LinkedInIcon className="w-5 h-5 text-[#0077b5]" /> },
              { title: "Upload resume", icon: <FileText className="w-5 h-5 text-[#0020B0]" /> },
            ].map((c) => (
              <div key={c.title} className={`${mobileCardClass} opacity-80 flex items-center gap-3`}>
                {c.icon}
                <span className="flex-1 text-sm font-bold text-zinc-900 dark:text-zinc-100">{c.title}</span>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-500">
                  Coming soon
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-3">
            {/* CARD 1: LinkedIn URL (validated + normalized only; never scraped) */}
            <section data-testid="card-linkedin-mobile" aria-labelledby="linkedin-card-title-mobile" className={profileCardClass}>
              <div className="w-16 h-16 mx-auto rounded-full bg-[#E6F2FF] flex items-center justify-center text-[#0020B0]">
                <LinkedInIcon className="w-8 h-8" />
              </div>
              <h3 id="linkedin-card-title-mobile" className="sr-only">
                LinkedIn profile URL
              </h3>
              <form onSubmit={handleSaveLinkedIn} className="space-y-3 text-left" noValidate>
                <div className="relative">
                  <input
                    type="url"
                    inputMode="url"
                    autoComplete="url"
                    data-testid="input-linkedin-url-mobile"
                    aria-label="LinkedIn profile URL (mobile)"
                    aria-invalid={Boolean(linkedinError)}
                    aria-describedby={linkedinError ? "linkedin-error-mobile" : undefined}
                    value={linkedinInput}
                    onChange={(e) => {
                      setLinkedinInput(e.target.value);
                      onLinkedinDraftChange?.(e.target.value);
                      setLinkedinError(null);
                      setLinkedinSaved(false);
                    }}
                    placeholder="linkedin.com/in/your-name"
                    className="w-full min-h-[48px] pl-4 pr-10 text-sm bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-xl text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-[#0082FF]"
                  />
                  {validateAndNormalizeLinkedInUrl(linkedinInput).valid && (
                    <Check
                      data-testid="linkedin-valid-check-mobile"
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[#0020B0]"
                      aria-hidden="true"
                    />
                  )}
                </div>
                {linkedinError && (
                  <p
                    id="linkedin-error-mobile"
                    role="alert"
                    data-testid="linkedin-error-mobile"
                    className="text-xs text-red-700 dark:text-red-300 flex items-center gap-1.5 [overflow-wrap:anywhere]"
                  >
                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{linkedinError}</span>
                  </p>
                )}
                <button
                  type="submit"
                  disabled={linkedinSaving || !linkedinInput.trim() || linkedinSaved}
                  data-testid="btn-save-linkedin-mobile"
                  className="w-full min-h-[48px] rounded-xl text-sm font-bold text-[#0F172A] bg-[#0082FF] hover:bg-[#0039F5] hover:text-white active:bg-[#0039F5] active:text-white disabled:opacity-50 inline-flex items-center justify-center gap-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0082FF] focus-visible:ring-offset-2"
                >
                  {linkedinSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                  {linkedinSaving ? "Saving..." : linkedinEverSaved ? "Update your LinkedIn URL" : "Save LinkedIn URL"}
                </button>
                {linkedinSaved && (
                  <p role="status" className="sr-only">
                    Saved
                  </p>
                )}
              </form>
              <button
                type="button"
                onClick={() => setShowLinkedinHelp((v) => !v)}
                aria-expanded={showLinkedinHelp}
                aria-controls="linkedin-help-mobile"
                data-testid="btn-linkedin-help-mobile"
                className="min-h-[44px] px-2 text-sm font-semibold text-[#0020B0] underline underline-offset-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0082FF]"
              >
                Where do I find my profile URL?
              </button>
              {showLinkedinHelp && (
                <p id="linkedin-help-mobile" className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  Open your own profile on LinkedIn. The address that starts with linkedin.com/in/ is your profile URL.
                </p>
              )}
            </section>

            {/* CARD 2: Resume upload (stored privately; text parsed server-side for ranking) */}
            <section data-testid="card-resume-mobile" aria-labelledby="resume-card-title-mobile" className={profileCardClass}>
              <div className="relative w-16 h-16 mx-auto rounded-full bg-[#E6F2FF] flex items-center justify-center text-[#0020B0]">
                <FileText className="w-8 h-8" aria-hidden="true" />
                {resumeName && (
                  <span
                    data-testid="resume-saved-badge-mobile"
                    className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-md bg-[#0082FF] text-white flex items-center justify-center"
                  >
                    <Check className="w-4 h-4" aria-hidden="true" />
                    <span className="sr-only">Saved</span>
                  </span>
                )}
              </div>
              <div>
                <h3 id="resume-card-title-mobile" className="text-base font-bold text-zinc-900 dark:text-zinc-100 break-all">
                  {resumeName || "Upload CV/resume"}
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">PDF or DOCX, up to 5 MB. Stored privately.</p>
              </div>
              <input
                ref={mobileFileInputRef}
                type="file"
                accept={ACCEPT}
                aria-label="Upload resume file (PDF or DOCX) (mobile)"
                data-testid="input-resume-file-mobile"
                onChange={(e) => void uploadResume(e.target.files?.[0] ?? null, e.currentTarget)}
                className="hidden"
              />
              <div className="space-y-2">
                <button
                  type="button"
                  data-testid="resume-dropzone-mobile"
                  onClick={openMobilePicker}
                  disabled={resumeUploading}
                  aria-describedby={resumeError ? "resume-error-mobile" : undefined}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    // A dropped File is already complete; there is no input to re-read.
                    void uploadResume(e.dataTransfer.files?.[0] ?? null, null);
                  }}
                  className={`w-full min-h-[48px] rounded-xl text-sm font-bold text-[#0F172A] bg-[#0082FF] hover:bg-[#0039F5] hover:text-white active:bg-[#0039F5] active:text-white disabled:opacity-50 inline-flex items-center justify-center gap-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0082FF] focus-visible:ring-offset-2${isDragging ? " ring-2 ring-[#0039F5]" : ""}`}
                >
                  {resumeUploading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Uploading and reading...
                    </>
                  ) : (
                    "Upload resume"
                  )}
                </button>
                {resumeName && resumeFileUrl && (
                  <>
                    <a data-testid="btn-resume-view-mobile" href={resumeFileUrl} target="_blank" rel="noopener noreferrer" className="w-full min-h-[44px] inline-flex items-center justify-center rounded-xl text-sm font-bold text-[#0020B0] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 hover:border-[#0082FF] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0082FF]">
                      View
                    </a>
                    <a data-testid="btn-resume-download-mobile" href={resumeFileUrl} download={resumeName} className="w-full min-h-[44px] inline-flex items-center justify-center rounded-xl text-sm font-bold text-[#0020B0] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 hover:border-[#0082FF] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0082FF]">
                      Download
                    </a>
                  </>
                )}
              </div>
              {resumeError && (
                <p
                  id="resume-error-mobile"
                  role="alert"
                  data-testid="resume-error-mobile"
                  className="text-xs text-red-700 dark:text-red-300 flex items-center justify-center gap-1.5"
                >
                  <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{resumeError}</span>
                </p>
              )}
              {resumeName && !resumeError && !resumeUnreadable && (
                <p data-testid="resume-success-mobile" className="text-xs text-[#0020B0] dark:text-brand-300 flex items-center justify-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Resume saved
                </p>
              )}
              {resumeName && !resumeError && resumeUnreadable && (
                <p
                  data-testid="resume-unreadable-mobile"
                  role="alert"
                  className="text-xs font-semibold text-amber-700 dark:text-amber-400 flex items-center justify-center gap-1.5"
                >
                  <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" /> We couldn&apos;t read this file
                </p>
              )}
              {resumeName && !resumeError && describeResumeParse(resumeParse) && (
                <p
                  data-testid="resume-parse-status-mobile"
                  data-status={resumeParse?.status}
                  aria-live="polite"
                  className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400"
                >
                  {describeResumeParse(resumeParse)}
                </p>
              )}
            </section>
          </div>
        )}

        <div className="fixed bottom-[var(--cm-cookie-notice-height,0px)] inset-x-0 z-30 bg-white/95 dark:bg-zinc-950/95 backdrop-blur-md border-t border-zinc-200/80 dark:border-zinc-800 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:static md:bg-transparent md:border-0 md:p-0 md:mt-8 md:backdrop-blur-none">
          <div className="max-w-lg md:max-w-none mx-auto space-y-2.5 md:space-y-4">
            <div className="w-full bg-zinc-100 dark:bg-zinc-800 h-1.5 md:h-2 rounded-full overflow-hidden">
              <div className="bg-[#0082FF] h-full rounded-full" style={{ width: "100%" }} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <span className="text-xs md:text-sm font-semibold text-zinc-400 dark:text-zinc-500">Step 2 of 2</span>
              <button
                type="button"
                disabled={isSaving || resumeUploading || linkedinSaving}
                onClick={handleFinish}
                data-testid="btn-onboarding-finish-mobile"
                className="min-h-[44px] px-6 sm:px-8 md:px-10 py-2.5 md:py-3.5 rounded-full text-sm md:text-base font-bold text-[#0F172A] bg-[#0082FF] hover:bg-[#0039F5] hover:text-white active:bg-[#0039F5] active:text-white shadow-md md:hover:shadow-lg transition disabled:opacity-50"
              >
                {isSaving
                  ? "Saving..."
                  : !isFeatureEnabled
                    ? "Skip for now"
                    : resumeName && !resumeUnreadable
                      ? "Finish"
                      : resumeName
                        ? "Upload a readable resume"
                        : "Add resume to continue"}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ============================================================
          DESKTOP (>=1024px): split-shell redesign with processing screen.
          ============================================================ */}
      <div className="hidden lg:flex min-h-screen w-full bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
        {/* 1. LEFT WELCOME PANEL (Consistent split shell with Step 1) */}
        <aside className="w-[42%] xl:w-[40%] bg-[#D8FF49] dark:bg-zinc-950 border-r border-brand-100/80 dark:border-zinc-800/80 flex flex-col justify-between p-12 sticky top-0 h-screen flex-shrink-0">
          <div>
            <div className="flex items-center gap-3">
              <div>
                <BrandIcon variant="full" height={36} className="h-9 w-auto" />
                <span className="block text-[11px] font-semibold text-brand-700 dark:text-brand-400">
                  Profile & Resume
                </span>
              </div>
            </div>
          </div>

          {/* Welcome Block */}
          <div className="space-y-4 max-w-md">
            <div className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-white/80 dark:bg-zinc-800/80 border border-brand-200/80 dark:border-brand-800/50 shadow-xs">
              <div className="w-2 h-2 rounded-full bg-brand-500" />
              <span className="text-xs font-bold text-zinc-800 dark:text-zinc-200">
                Personalized Matching
              </span>
            </div>

            <h1 className="text-3xl xl:text-4xl font-black text-zinc-900 dark:text-white tracking-tight leading-tight">
              Supercharge your match with your resume
            </h1>

            <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
              {isFeatureEnabled
                ? "Upload your resume or LinkedIn PDF to extract verified skills and experience for highly targeted job matches. A resume is required; the LinkedIn URL is optional."
                : "Profile extras are coming soon. Continue to view your personalized recommendations."}
            </p>
          </div>

          <div className="text-xs text-zinc-400 dark:text-zinc-500">
            Step 2 of 2 · Resume & LinkedIn Profile
          </div>
        </aside>

        {/* 2. RIGHT FORM PANEL */}
        <section className="flex-1 flex flex-col justify-between min-h-screen bg-white dark:bg-zinc-950">
          <div>
            {/* Top Header Row with Back and Logout */}
            <div className="w-full flex items-center justify-between px-8 pt-6 pb-2">
              <button
                type="button"
                onClick={onBack}
                disabled={isSaving || resumeUploading || linkedinSaving}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 transition disabled:opacity-40"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to preferences</span>
              </button>

              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 transition"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Logout</span>
                </button>
              )}
            </div>

            {/* Form Content / Cards */}
            <div className="max-w-xl w-full mx-auto px-8 py-6 space-y-6 [@media(max-height:820px)]:py-3 [@media(max-height:820px)]:space-y-4">
              {!isFeatureEnabled ? (
                <div className="space-y-4">
                  {[
                    { title: "LinkedIn profile", icon: <LinkedInIcon className="w-5 h-5 text-[#0077b5]" /> },
                    { title: "Upload resume", icon: <FileText className="w-5 h-5 text-brand-600" /> },
                  ].map((c) => (
                    <div key={c.title} className={`${cardClass} opacity-80 flex flex-row items-center gap-3`}>
                      {c.icon}
                      <span className="flex-1 text-sm font-bold text-zinc-900 dark:text-zinc-100">{c.title}</span>
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-500">
                        Coming soon
                      </span>
                    </div>
                  ))}
                </div>
              ) : resumeUploading ? (
                /* Mounting honest OnboardingProcessingScreen while request is pending */
                <OnboardingProcessingScreen
                  fileName={pendingUploadName}
                  statusText="Uploading and reading your resume..."
                  subText="Extracting your skills, job roles, and experience to rank your recommended matches."
                />
              ) : (
                <div className="space-y-6">
                  {/* CARD 1: Resume or LinkedIn "Save to PDF" upload */}
                  <section data-testid="card-resume" aria-labelledby="resume-card-title" className={cardClass}>
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-2xl bg-brand-500/10 flex items-center justify-center text-brand-600 flex-shrink-0">
                        <FileText className="w-5 h-5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <h3 id="resume-card-title" className="text-sm font-bold text-zinc-900 dark:text-zinc-100 break-words">
                          Upload resume or LinkedIn PDF
                        </h3>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 break-words">PDF or DOCX, up to 5 MB. Stored privately.</p>
                      </div>
                      <div className="flex-shrink-0">
                        {resumeName ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand-600 dark:text-brand-400">
                            <Check className="w-3 h-3" /> Saved
                          </span>
                        ) : (
                          <span className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">Required</span>
                        )}
                      </div>
                    </div>

                    {(
                      <>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept={ACCEPT}
                          aria-label="Upload resume file (PDF or DOCX)"
                          data-testid="input-resume-file"
                          onChange={(e) => void uploadResume(e.target.files?.[0] ?? null, e.currentTarget)}
                          className="hidden"
                        />
                        <button
                          type="button"
                          data-testid="resume-dropzone"
                          onClick={openPicker}
                          disabled={resumeUploading}
                          aria-describedby={resumeError ? "resume-error" : undefined}
                          onDragOver={(e) => {
                            e.preventDefault();
                            setIsDragging(true);
                          }}
                          onDragLeave={(e) => {
                            e.preventDefault();
                            setIsDragging(false);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            setIsDragging(false);
                            // A dropped File is already complete; there is no input to re-read.
                            void uploadResume(e.dataTransfer.files?.[0] ?? null, null);
                          }}
                          className={`w-full border-2 border-dashed rounded-2xl p-6 sm:p-8 text-center transition flex flex-col items-center justify-center min-h-[160px] ${
                            isDragging
                              ? "border-brand-500 bg-brand-50/50 dark:bg-brand-900/30"
                              : "border-zinc-300 dark:border-zinc-700 hover:border-brand-500/80 bg-zinc-50/50 dark:bg-zinc-800/40"
                          }`}
                        >
                          {resumeName ? (
                            <span className="flex flex-col items-center gap-1.5">
                              <FileCheck className="w-7 h-7 text-brand-600" />
                              <span className="text-xs font-bold text-zinc-900 dark:text-zinc-100 break-all">{resumeName}</span>
                              <span className="text-[11px] text-brand-600 dark:text-brand-400 font-medium">Choose another file to replace</span>
                            </span>
                          ) : (
                            <span className="flex flex-col items-center gap-1.5">
                              <Upload className="w-7 h-7 text-zinc-400" />
                              <span className="text-xs font-bold text-zinc-800 dark:text-zinc-200">Choose a file or drag & drop</span>
                              <span className="text-[11px] text-zinc-400 dark:text-zinc-500">PDF or DOCX up to 5 MB</span>
                            </span>
                          )}
                        </button>

                        <p data-testid="resume-linkedin-hint" className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                          No resume handy? Upload your LinkedIn profile instead: on LinkedIn, open your profile, tap{" "}
                          <span className="font-semibold text-zinc-700 dark:text-zinc-300">More</span>, then{" "}
                          <span className="font-semibold text-zinc-700 dark:text-zinc-300">Save to PDF</span>, and add that file here.
                        </p>

                        {resumeError && (
                          <p
                            id="resume-error"
                            role="alert"
                            data-testid="resume-error"
                            className="text-xs text-red-700 dark:text-red-300 flex items-center gap-1.5"
                          >
                            <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" /> {resumeError}
                          </p>
                        )}

                        {resumeName && !resumeError && !resumeUnreadable && (
                          <p data-testid="resume-success" className="text-xs text-brand-700 dark:text-brand-300 flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Resume saved
                          </p>
                        )}

                        {resumeName && !resumeError && resumeUnreadable && (
                          <p
                            data-testid="resume-unreadable"
                            role="alert"
                            className="text-xs font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1.5"
                          >
                            <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" /> We couldn&apos;t read this file
                          </p>
                        )}

                        {resumeName && !resumeError && describeResumeParse(resumeParse) && (
                          <p
                            data-testid="resume-parse-status"
                            data-status={resumeParse?.status}
                            aria-live="polite"
                            className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400"
                          >
                            {describeResumeParse(resumeParse)}
                          </p>
                        )}
                      </>
                    )}
                  </section>

                  {/* CARD 2: LinkedIn profile URL */}
                  <section data-testid="card-linkedin" aria-labelledby="linkedin-card-title" className={cardClass}>
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-2xl bg-[#0077b5]/10 flex items-center justify-center text-[#0077b5] flex-shrink-0">
                        <LinkedInIcon className="w-5 h-5" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <h3 id="linkedin-card-title" className="text-sm font-bold text-zinc-900 dark:text-zinc-100 break-words">
                          LinkedIn profile URL
                        </h3>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 break-words">e.g. https://www.linkedin.com/in/yourname</p>
                      </div>
                      <div className="flex-shrink-0">
                        {linkedinSaved ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand-600 dark:text-brand-400">
                            <Check className="w-3 h-3" /> Saved
                          </span>
                        ) : linkedinSkipped ? (
                          <span className="text-[11px] font-semibold text-zinc-400">Skipped</span>
                        ) : (
                          <SkipLink onClick={() => setLinkedinSkipped(true)} label="Skip LinkedIn URL" testId="skip-linkedin" />
                        )}
                      </div>
                    </div>

                    {!linkedinSkipped && (
                      <form onSubmit={handleSaveLinkedIn} className="space-y-3" noValidate>
                        <div className="space-y-2">
                          <input
                            type="url"
                            inputMode="url"
                            autoComplete="url"
                            data-testid="input-linkedin-url"
                            aria-label="LinkedIn profile URL"
                            aria-invalid={Boolean(linkedinError)}
                            aria-describedby={linkedinError ? "linkedin-error" : undefined}
                            value={linkedinInput}
                            onChange={(e) => {
                              setLinkedinInput(e.target.value);
                              onLinkedinDraftChange?.(e.target.value);
                              setLinkedinError(null);
                              setLinkedinSaved(false);
                            }}
                            placeholder="https://www.linkedin.com/in/your-profile"
                            className="w-full px-4 py-2.5 sm:py-3 text-sm bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-2xl text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-brand-500"
                          />
                          {linkedinError && (
                            <p
                              id="linkedin-error"
                              role="alert"
                              data-testid="linkedin-error"
                              className="text-xs text-red-700 dark:text-red-300 flex items-center gap-1.5"
                            >
                              <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" /> {linkedinError}
                            </p>
                          )}
                        </div>
                        <div className="flex justify-end pt-1">
                          <button
                            type="submit"
                            disabled={linkedinSaving || !linkedinInput.trim() || linkedinSaved}
                            data-testid="btn-save-linkedin"
                            className="px-5 sm:px-6 py-2 sm:py-2.5 rounded-full text-xs sm:text-sm font-bold text-white bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 disabled:opacity-50 inline-flex items-center gap-1.5 shadow-xs"
                          >
                            {linkedinSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            {linkedinSaved ? "Saved" : linkedinSaving ? "Saving..." : "Save"}
                          </button>
                        </div>
                      </form>
                    )}
                  </section>
                </div>
              )}
            </div>
          </div>

          {/* 3. Bottom Navigation Bar */}
          <div className="w-full bg-white/95 dark:bg-zinc-950/95 backdrop-blur-md border-t border-zinc-100 dark:border-zinc-800 p-6 mt-6 lg:sticky lg:bottom-[var(--cm-cookie-notice-height,0px)] lg:z-30 [@media(max-height:820px)]:p-3 [@media(max-height:820px)]:mt-2">
            <div className="max-w-xl mx-auto space-y-3">
              <div className="w-full bg-zinc-100 dark:bg-zinc-800 h-2 rounded-full overflow-hidden">
                <div className="bg-brand-500 h-full rounded-full" style={{ width: "100%" }} />
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className="text-sm font-semibold text-zinc-400 dark:text-zinc-500">Step 2 of 2</span>
                <button
                  type="button"
                  disabled={isSaving || resumeUploading || linkedinSaving}
                  onClick={handleFinish}
                  data-testid="btn-onboarding-finish"
                  className="px-10 py-3.5 rounded-full text-base font-bold text-white bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 shadow-md hover:shadow-lg transition disabled:opacity-50"
                >
                  {isSaving
                    ? "Saving..."
                    : !isFeatureEnabled
                      ? "Skip for now & Continue to Jobs"
                      : resumeName && !resumeUnreadable
                        ? "Continue to Jobs"
                        : resumeName
                          ? "Upload a readable resume"
                          : "Add your resume to continue"}
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Resume required. One dialog for both breakpoints: the phone and the desktop trees both call handleFinish.
          There is no way past it without a resume - the only action that answers it is the upload itself, and the
          secondary button just returns to the step. No click-outside dismissal. */}
      {resumeBlocked && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-slate-900/60">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="resume-required-title"
            aria-describedby="resume-required-body"
            data-testid="resume-required"
            className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-6 shadow-2xl text-center space-y-3"
          >
            <h2
              id="resume-required-title"
              className="text-lg font-bold text-zinc-900 dark:text-zinc-100"
            >
              {resumeBlocked === "unreadable" ? "We couldn't read this file" : "Add your resume to continue"}
            </h2>
            <p
              id="resume-required-body"
              className="text-sm leading-relaxed text-zinc-600 dark:text-zinc-400"
            >
              {resumeBlocked === "unreadable"
                ? "We saved your file, but we could not read it - it looks like a scan, an image, or a layout we cannot make text of. Your match score and your job feed are built from what we read, so upload a PDF or DOCX we can read. If it came from another app, re-export it first."
                : "Your match score and your job feed are built from your resume. Without one we cannot show you roles that fit, so this step needs a resume before it can finish."}
            </p>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={startResumeUpload}
                data-testid="resume-required-upload"
                className="min-h-[44px] px-5 rounded-full text-sm font-bold text-[#0F172A] bg-[#0082FF] hover:bg-[#0039F5] hover:text-white transition"
              >
                {resumeBlocked === "unreadable" ? "Upload a readable resume" : "Upload resume"}
              </button>
              <button
                type="button"
                onClick={() => setResumeBlocked(null)}
                data-testid="resume-required-back"
                className="min-h-[44px] px-5 rounded-full text-sm font-semibold text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition"
              >
                Not now
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
