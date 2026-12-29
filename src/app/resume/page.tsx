"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "react-toastify";
import LoggedInAppShell from "@/components/shell/LoggedInAppShell";
import MobileResumeDesktopNotice from "@/components/resume/MobileResumeDesktopNotice";
import ResumeUploadAndConfirm from "@/components/resume/ResumeUploadAndConfirm";
import {
  getCandidateProfile,
  deleteCandidateProfile,
  saveCandidateProfileLocally,
  saveCandidateProfileToSupabase,
  getLatestResumeFile,
} from "@/lib/resume/storage";
import { fetchOnboardingResumePresence } from "@/lib/resume/presence";
import { MAX_RESUME_UPLOAD_BYTES, RESUME_ACCEPT_ATTR, RESUME_FORMATS_COPY } from "@/lib/resume/parser";
import { CandidateProfile } from "@/lib/resume/types";
import { getAuthUser } from "@/lib/auth/session";
import { getProAccessStatus } from "@/lib/billing/subscription";
import { downloadAtsResumeDocx, downloadAtsResumeText } from "@/lib/resume/tailor";
import type { User } from "@supabase/supabase-js";
import { phCapture } from "@/lib/analytics/posthog";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import {
  FileText,
  Download,
  Trash2,
  CheckCircle2,
  Eye,
  EyeOff,
  Edit3,
  X,
  MapPin,
  Mail,
  Phone,
  Briefcase,
  GraduationCap,
  ChevronDown,
  ChevronUp,
  MoreHorizontal,
} from "lucide-react";

/**
 * The resume page is a Pro surface (owner, 29 Dec 2026: "resume section ko lock kardo"). A Free reader who asks for
 * it is sent to the one screen where a plan is actually bought, carrying /resume as the way back once payment is
 * confirmed. Same exit as the tracker's paywall (owner, 17 Dec 2026: "wherever a paywall appears, take them to the
 * pricing page"), which is the pattern this copies rather than a second lock style.
 *
 * The divergence from the tracker is deliberate (main, 29 Dec 2026): the tracker fails CLOSED on a plan read that has
 * not answered, and this page fails OPEN. The two mistakes are not the same size. Failing closed here would tell a
 * paying Pro reader to buy what they already own, which reads as alarm or a support message; failing open briefly
 * shows a Free reader a page they should not have. One costs a customer's confidence, the other costs a page view.
 * So this component is reached only by a read that came back and said Free - never by a read that never came back.
 */
function RedirectToPricing({ next }: { next: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(`/pricing?next=${encodeURIComponent(next)}`);
  }, [router, next]);
  return null;
}

function ResumeSkeleton({ user, isPro, authResolved = false }: { user?: User | null; isPro?: boolean; authResolved?: boolean }) {
  return (
    <LoggedInAppShell pageLabel="RESUME" user={user} authResolved={authResolved} isPro={isPro}>
      <MobileResumeDesktopNotice />
      <div className="hidden sm:contents" data-testid="desktop-resume-tools">
      <div className="max-w-[1176px] w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        <div className="flex items-center justify-between pb-4 border-b border-[#E2E8F0]">
          <div className="h-8 w-36 bg-[#E2E8F0] animate-pulse rounded-full" />
          <div className="h-10 w-36 bg-[#E2E8F0] animate-pulse rounded-full" />
        </div>
        <div className="h-28 w-full bg-white rounded-[16px] ring-1 ring-[#E2E8F0] animate-pulse" />
      </div>
      </div>

    </LoggedInAppShell>
  );
}

function formatTimeAgo(dateStr?: string): string {
  if (!dateStr) return "Recently";
  const date = new Date(dateStr);
  const diffMs = Date.now() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "1 day ago";
  return `${diffDays} days ago`;
}

export default function ResumePage() {
  const router = useRouter();

  const [candidate, setCandidate] = useState<CandidateProfile | null>(null);
  const [isPro, setIsPro] = useState(false);
  // False while the billing answer is not definitive. Downstream surfaces must not read an unknown
  // answer as Free, so they get no plan at all until this is true.
  const [isProDefinitive, setIsProDefinitive] = useState(false);
  const [loading, setLoading] = useState(true);
  /** The user whose resume this page has already started loading, so a re-run of the mount effect cannot load twice. */
  const loadedForUser = useRef<string | null>(null);
  /**
   * Which read is the newest (25 Dec 2026). `loading` is the skeleton, and the skeleton belongs to the newest read: an
   * older read finishing must not end it while a newer one is still running. Two reads overlap in practice - one confirm
   * saves locally and then saves again inside `saveConfirmedCandidateProfile`, so the profile-updated event arrives
   * twice - and without this the first read's `finally` painted the empty state over the second read's work.
   */
  const loadSeq = useRef(0);
  // Whether the profile read actually answered. A failed read is not an empty resume: an empty state here invites
  // the user to upload over a profile that exists, so the empty state renders only after a read that succeeded.
  const [readFailed, setReadFailed] = useState(false);
  // Owner report 11 Dec: the upload writes the file to storage before any profile row exists, and the page only
  // ever read the row. A resume that was uploaded but whose save failed was drawn as the empty "Add your resume"
  // card. This holds the newest stored file so the empty state can say what actually happened.
  const [storedResumeFile, setStoredResumeFile] = useState<string | null>(null);
  // Owner walk, 19 Dec: a PDF uploaded at onboarding was read and used to score the feed (68/68/68/56...), and this
  // page told the reader its "details were not confirmed". The page read the file's presence through the second door
  // and threw away the one field that says the parse succeeded - `usable` - so a resume the feed was ranking with was
  // described here as unread. The rule is the same one the feed and the job detail already use (resumeStateFrom): a
  // parsed onboarding upload counts as a resume we have fields for.
  const [onboardingResumeUsable, setOnboardingResumeUsable] = useState(false);
  const [user, setUser] = useState<User | null>(null);

  // Resume card state
  const [resumeTitle, setResumeTitle] = useState<string>("Master Resume");
  const [isViewDetailsOpen, setIsViewDetailsOpen] = useState<boolean>(false);
  const [isRenameModalOpen, setIsRenameModalOpen] = useState<boolean>(false);
  const [renameInput, setRenameInput] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  // Owner, 15 Dec: the file picker closed and the screen did not change until the review appeared. The parse lives in
  // ResumeUploadAndConfirm; it reports its state up so this card can show the reader that work is happening.
  const [isParsing, setIsParsing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isMenuOpen, setIsMenuOpen] = useState<boolean>(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close dropdown on outside click
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false);
      }
    };
    if (isMenuOpen) {
      document.addEventListener("mousedown", handleOutsideClick);
    }
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [isMenuOpen]);

  const loadData = useCallback(async (userId?: string) => {
    const seq = ++loadSeq.current;
    setReadFailed(false);
    // The plan never gates the resume. A billing read that fails or stalls used to hold this page in its
    // skeleton for ever, because the whole load waited on it. It arrives on its own; the resume draws now.
    void getProAccessStatus(userId)
      .then((proRes) => {
        setIsPro(Boolean(proRes.isPro));
        setIsProDefinitive(Boolean(proRes.isDefinitive));
      })
      .catch(() => {});
    try {
      const cp = await getCandidateProfile(userId);
      if (cp && cp.confirmedAt) {
        setCandidate(cp);
        setStoredResumeFile(null);
        if (typeof window !== "undefined") {
          const savedLabel = localStorage.getItem("careermonke_resume_title");
          if (savedLabel) {
            setResumeTitle(savedLabel);
          } else if (cp.name) {
            setResumeTitle(`${cp.name} - Resume`);
          }
        }
      } else {
        setCandidate(null);
        // A storage read that fails means "unknown", not "no file": it must never turn into a read failure.
        let latest: string | null = null;
        try {
          latest = await getLatestResumeFile(userId);
        } catch {
          latest = null;
        }
        setStoredResumeFile(latest);
        if (!latest) {
          // The same file can arrive through the other door: a resume uploaded during onboarding Step 2 lives in
          // the same private bucket under <uid>/onboarding/ and is recorded in onboarding_resume_uploads. Read it
          // without holding the page on it: an unreachable or placeholder Supabase URL must never delay the
          // empty state, which is the first thing the user sees.
          void fetchOnboardingResumePresence(userId)
            .then((presence) => {
              if (presence.storagePath) setStoredResumeFile(presence.storagePath);
              setOnboardingResumeUsable(presence.usable);
            })
            .catch(() => {});
        }
      }
    } catch {
      setCandidate(null);
      setReadFailed(true);
    } finally {
      // Only the newest read owns the skeleton (25 Dec 2026). A read that has been superseded still records what it
      // found, but it must not decide that the page is done: a newer read is the one the reader is waiting for.
      if (loadSeq.current === seq) setLoading(false);
    }
  }, []);

  useEffect(() => {
    getAuthUser().then((u) => {
      if (!u) {
        router.replace("/login?returnTo=/resume");
        return;
      }
      // One load per user (25 Dec 2026). This effect also subscribes to the profile-updated event and has to stay
      // mounted; if it re-runs it must not start a second read of the same resume, because two reads in flight race
      // each other's `finally` and the loser paints the empty state while the winner is still reading - the same
      // flash row 199 closed on the event path. The ref makes the load idempotent whatever the dependencies do.
      if (loadedForUser.current === u.id) return;
      loadedForUser.current = u.id;
      // The ref above already returns for the same user, so this is reached only with a new one: a plain set.
      setUser(u);
      loadData(u.id);
    }).catch(() => {
      // A lookup that rejects starts no read, so nothing else can clear the flag: without this the page stays in its
      // skeleton for ever (25 Dec 2026). Same reason the update handler below catches.
      setLoading(false);
    });

    const handleUpdate = () => {
      // Row 199, 20 Dec 2026: this re-read ran with the page already out of its skeleton, so a reader who had just
      // uploaded and confirmed saw "Add your resume" for as long as the read took - a save that succeeded reading as
      // a save that vanished. The skeleton is the same state the first load shows; there is no empty state while a
      // read is in flight.
      //
      // Set here, synchronously, and not inside the lookup's continuation (25 Dec 2026): the event can arrive when
      // the page is already out of its skeleton, and a flag set one microtask later leaves a window in which the
      // empty state is the truth on screen - the very flash this handler exists to prevent. The read itself is the
      // only thing that clears it, in loadData's `finally`, so nothing else can end the skeleton early.
      setLoading(true);
      getAuthUser()
        .then((u) => {
          if (!u) {
            setLoading(false);
            return;
          }
          setUser(u);
          void loadData(u.id);
        })
        .catch(() => setLoading(false));
    };
    window.addEventListener("careermonke_profile_updated", handleUpdate);
    return () => window.removeEventListener("careermonke_profile_updated", handleUpdate);
  }, [router, loadData]);

  const [confirmingDeleteFacts, setConfirmingDeleteFacts] = useState(false);

  const askDeleteProfile = () => {
    phCapture("destructive_action_pressed", { action: "resume_facts_delete", surface: "resume" });
    setConfirmingDeleteFacts(true);
  };

  /* Row 249: an in-page confirmation instead of window.confirm - a native dialog is invisible to replay, blocks
     the main thread while it is up, and is auto-answered false once a browser suppresses dialogs. Same words, one
     confirm step, and the press itself is recorded. */
  const handleDeleteProfile = async () => {
    // The message says only what happened, and only after it happened. The old one claimed the resume facts were
    // deleted and the scores reset whether or not the delete had removed anything.
    try {
      await deleteCandidateProfile();
    } catch (err: any) {
      setIsMenuOpen(false);
      toast.error(err?.message || "Your resume could not be deleted. Please try again.");
      return;
    }
    setCandidate(null);
    if (typeof window !== "undefined") {
      localStorage.removeItem("careermonke_resume_title");
    }
    setIsMenuOpen(false);
    toast.info("Resume deleted. Your match scores will build again from your next resume.");
  };

  const handleOpenRename = () => {
    setRenameInput(resumeTitle);
    setIsRenameModalOpen(true);
    setIsMenuOpen(false);
  };

  const handleSaveRename = async () => {
    const trimmed = renameInput.trim();
    if (!trimmed) {
      toast.error("Resume title cannot be empty.");
      return;
    }
    setResumeTitle(trimmed);
    if (typeof window !== "undefined") {
      localStorage.setItem("careermonke_resume_title", trimmed);
    }
    if (candidate) {
      const updated: CandidateProfile = {
        ...candidate,
        updatedAt: new Date().toISOString(),
      };
      setCandidate(updated);
      saveCandidateProfileLocally(updated);
      await saveCandidateProfileToSupabase(updated);
    }
    setIsRenameModalOpen(false);
    toast.success("Resume renamed successfully");
  };

  const handleProfileConfirmed = (cp: CandidateProfile) => {
    setCandidate(cp);
    const newTitle = cp.name ? `${cp.name} - Resume` : "Master Resume";
    setResumeTitle(newTitle);
    if (typeof window !== "undefined") {
      localStorage.setItem("careermonke_resume_title", newTitle);
    }
    setSelectedFile(null);
    toast.success("Resume facts confirmed successfully!");
  };

  // Own Resume page, upload and manual entry are open to every signed-in user (Free and Pro).
  // Pro stays only for the AI extras (isPro is still passed to them).
  if (loading) {
    return <ResumeSkeleton user={user} isPro={isProDefinitive ? isPro : undefined} />;
  }

  // The resume page is Pro (owner, 29 Dec 2026). The line above recorded the earlier rule - every signed-in reader
  // reached this page, and Pro stayed only for the AI extras - and that rule is what this card replaces. The reason
  // the earlier shape existed still holds and is why the gate below is shaped the way it is: a billing read that
  // fails or stalls must not hold the page, so the page draws on its own read and the plan arrives beside it. Nothing
  // here waits on the plan, and nothing is redirected on a plan that has not answered.
  //
  // Fail open (main, 29 Dec 2026): only a read that came back and said Free sends the reader to pricing. An unknown
  // plan serves the page, which is the opposite of the tracker's bound-and-fail-closed gate, and the reason is who
  // pays for each mistake - see RedirectToPricing above. A Free reader is caught as soon as the answer lands, and a
  // Pro reader whose billing read blips keeps their resume instead of being sold what they own.
  if (user && isProDefinitive && !isPro) {
    return <RedirectToPricing next="/resume" />;
  }

  const isConfirmed = Boolean(candidate && candidate.confirmedAt);
  const uploadedDateStr = candidate?.confirmedAt || candidate?.updatedAt;
  const formattedDate = uploadedDateStr
    ? new Date(uploadedDateStr).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "Recently";
  const createdAgo = formatTimeAgo(candidate?.confirmedAt || candidate?.updatedAt);
  const lastModifiedAgo = formatTimeAgo(candidate?.updatedAt || candidate?.confirmedAt);

  const initialLetter = (
    candidate?.name?.trim().charAt(0) ||
    user?.email?.charAt(0) ||
    "A"
  ).toUpperCase();

  return (
    <LoggedInAppShell pageLabel="RESUME" user={user} authResolved={!loading} isPro={isProDefinitive ? isPro : undefined} hasOwnPageHeading>
      <MobileResumeDesktopNotice />
      <div className="hidden sm:contents" data-testid="desktop-resume-tools">
      <div className="w-full max-w-[1176px] mx-auto px-4 lg:px-0 py-6 sm:py-8 space-y-6">
        {/* ================================================================= */}
        {/* PAGE HEADER: "RESUME" bold 24px                                   */}
        {/* ================================================================= */}
        <div
          data-testid="resume-page-header"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#E2E8F0]"
        >
          <div>
            <h1 className="text-[24px] font-extrabold text-[#0F172A] tracking-tight">
              RESUME <span className="sr-only">Resumes</span>
            </h1>
            <p className="text-[13px] text-[#475569] mt-0.5">
              Your resume and match profile.
            </p>
          </div>
        </div>

        {/* ================================================================= */}
        {/* INFO ROW: Verified resume status & single + Add Resume entry point*/}
        {/* ================================================================= */}
        {candidate && <>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-1 text-[14px] font-medium text-[#0F172A]">
          <div className="flex items-center gap-2">
            <span className="w-6 h-6 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#2563EB] flex items-center justify-center text-xs font-bold shrink-0">
              💬
            </span>
            <span>
              {candidate && candidate.confirmedAt
                ? "Resume ready for matching."
                : candidate
                ? "Review your resume details."
                : "Add your resume to see match scores."}
            </span>
            <span
              title="Career Monke uses your confirmed resume facts to calculate match scores."
              className="text-[#64748B] hover:text-[#0F172A] cursor-help inline-flex items-center"
            >
              ⓘ
            </span>
          </div>

          {/* Owner walk, 19 Dec: this button said "Add Resume" and one row existed before and after - a reader who
              pressed it expecting a second resume lost the first. The page stores one profile per account, so the
              label says what the press does. There is no "Add" case to branch to: this row only renders inside
              `candidate &&`, so the false branch was a state the page cannot be in. */}
          <button
            type="button"
            data-testid="upload-resume-button"
            title="Replaces your current primary resume"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[13px] font-semibold text-[#0F172A] transition shadow-2xs self-start sm:self-auto cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
          >
            <span className="w-4 h-4 rounded bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center font-bold text-xs">
              +
            </span>
            <span>Replace resume</span>
          </button>
        </div>

        </>}
        {/* ================================================================= */}
        {/* RESUMES TABLE CARD (Measured: 1176px w, 16px radius, 80px row)    */}
        {/* ================================================================= */}
        {candidate ? (
          <div
            data-testid="resume-list-container"
            className="space-y-4"
          >
            <div
              data-testid="resume-card"
              className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] shadow-none overflow-hidden"
            >
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="h-[49px] border-b border-[#E2E8F0] text-[13px] font-semibold text-[#0F172A] bg-white">
                      <th className="py-3 px-3 sm:px-6 font-semibold">Resume</th>
                      {/* The role the resume itself states. This column said "Target Job Title" and printed the
                          summary sentence, because there is no target-title field to read: CandidateProfile carries a
                          headline, a summary, skills, experience, education and certifications, and nothing else. Live,
                          20 Dec 2026, the cell read "Backend engineer with four years building Python services and data
                          pipelines." under that heading. A target title would need a field first. */}
                      <th className="py-3 px-4 font-semibold hidden md:table-cell">Current Role</th>
                      <th className="py-3 px-4 font-semibold hidden lg:table-cell">Last Modified</th>
                      <th className="py-3 px-4 font-semibold hidden sm:table-cell">Created</th>
                      <th className="py-3 px-3 sm:px-6 text-right font-semibold">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="h-[80px] border-b border-[#E2E8F0] last:border-b-0 hover:bg-[#F8FAFC]/80 transition-colors">
                      {/* Column 1: Resume */}
                      <td className="py-2.5 px-3 sm:px-6 align-middle">
                        <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0">
                          {/* Hexagon/Tile Avatar */}
                          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] flex items-center justify-center text-[#2563EB] font-bold text-[14px] sm:text-[15px] shrink-0">
                            {initialLetter}
                          </div>

                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 sm:gap-2">
                              <h3 className="text-[14px] sm:text-[15px] font-bold text-[#0F172A] truncate max-w-[130px] sm:max-w-[280px]">
                                {resumeTitle}
                              </h3>

                              {/* PRIMARY Pill */}
                              <span
                                title="Primary resume used for match scoring and recommendations"
                                className="inline-flex items-center gap-0.5 sm:gap-1 text-[10px] sm:text-[11px] font-bold px-1.5 sm:px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE] shrink-0 whitespace-nowrap"
                              >
                                <span>★</span>
                                <span>PRIMARY</span>
                                <span className="text-[10px] text-[#2563EB]">ⓘ</span>
                              </span>
                            </div>

                            <div className="text-[13px] text-[#64748B] flex items-center gap-2 flex-wrap">
                              <span>Uploaded {formattedDate}</span>
                              {candidate.name && (
                                <>
                                  <span>•</span>
                                  <span className="text-[#475569] truncate max-w-[120px]">{candidate.name}</span>
                                </>
                              )}
                              {/* Status Chip */}
                              {isConfirmed ? (
                                <span
                                  data-testid="resume-status-chip"
                                  className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#DCFCE7] text-[#166534] border border-[#BBF7D0] inline-flex items-center"
                                >
                                  Confirmed · Analysis Complete
                                </span>
                              ) : (
                                <span
                                  data-testid="resume-status-chip"
                                  className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A] inline-flex items-center"
                                >
                                  Needs review
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Column 2: Current Role - the most recent role the resume states, never the summary. */}
                      <td className="py-2.5 px-4 align-middle hidden md:table-cell text-[13px] text-[#475569]">
                        <span className="truncate block max-w-[180px]">
                          {candidate.experience?.[0]?.role || "—"}
                        </span>
                      </td>

                      {/* Column 3: Last Modified */}
                      <td className="py-2.5 px-4 align-middle hidden lg:table-cell text-[13px] text-[#64748B]">
                        {lastModifiedAgo}
                      </td>

                      {/* Column 4: Created */}
                      <td className="py-2.5 px-4 align-middle hidden sm:table-cell text-[13px] text-[#64748B]">
                        {createdAgo}
                      </td>

                      {/* Column 5: Action Menu */}
                      <td className="py-2.5 px-3 sm:px-6 align-middle text-right">
                        <div
                          ref={menuRef}
                          data-testid="resume-actions-row"
                          className="relative inline-flex items-center gap-0.5 sm:gap-1 justify-end"
                        >
                          {/* Direct icon buttons for quick access & strict test suite contract */}
                          <button
                            type="button"
                            onClick={() => setIsViewDetailsOpen(!isViewDetailsOpen)}
                            title={isViewDetailsOpen ? "Hide preview" : "View details"}
                            aria-label="View resume details"
                            className="p-1.5 rounded-full text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition cursor-pointer"
                          >
                            {isViewDetailsOpen ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>

                          <button
                            type="button"
                            onClick={handleOpenRename}
                            title="Rename resume"
                            aria-label="Rename resume"
                            className="p-1.5 rounded-full text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition cursor-pointer"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={askDeleteProfile}
                            title="Delete resume facts"
                            aria-label="Delete resume"
                            className="p-1.5 rounded-full text-[#475569] hover:text-[#DC2626] hover:bg-[#FEE2E2] transition cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>

                          {/* "..." More menu button matching target reference */}
                          <button
                            type="button"
                            onClick={() => setIsMenuOpen(!isMenuOpen)}
                            aria-label="More options"
                            title="More options"
                            className="p-1.5 rounded-full text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition cursor-pointer"
                          >
                            <MoreHorizontal className="w-4 h-4" />
                          </button>

                          {/* Dropdown Menu */}
                          {isMenuOpen && (
                            <div className="absolute right-0 top-full mt-1.5 w-48 bg-white rounded-xl shadow-lg ring-1 ring-[#E2E8F0] py-1.5 z-30 text-left animate-fadeIn">
                              <button
                                type="button"
                                onClick={() => {
                                  setIsViewDetailsOpen(!isViewDetailsOpen);
                                  setIsMenuOpen(false);
                                }}
                                className="w-full px-3.5 py-2 text-[13px] text-[#0F172A] hover:bg-[#F8FAFC] flex items-center gap-2"
                              >
                                <Eye className="w-4 h-4 text-[#64748B]" />
                                <span>{isViewDetailsOpen ? "Hide Preview" : "View Preview"}</span>
                              </button>
                              <button
                                type="button"
                                onClick={handleOpenRename}
                                className="w-full px-3.5 py-2 text-[13px] text-[#0F172A] hover:bg-[#F8FAFC] flex items-center gap-2"
                              >
                                <Edit3 className="w-4 h-4 text-[#64748B]" />
                                <span>Rename Resume</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  downloadAtsResumeDocx(candidate);
                                  setIsMenuOpen(false);
                                }}
                                className="w-full px-3.5 py-2 text-[13px] text-[#0F172A] hover:bg-[#F8FAFC] flex items-center gap-2"
                              >
                                <Download className="w-4 h-4 text-[#2563EB]" />
                                <span>Export Word (.docx)</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  downloadAtsResumeText(candidate);
                                  setIsMenuOpen(false);
                                }}
                                className="w-full px-3.5 py-2 text-[13px] text-[#0F172A] hover:bg-[#F8FAFC] flex items-center gap-2"
                              >
                                <FileText className="w-4 h-4 text-[#64748B]" />
                                <span>Export Text (.txt)</span>
                              </button>
                              <div className="border-t border-[#E2E8F0] my-1" />
                              <button
                                type="button"
                                onClick={handleDeleteProfile}
                                className="w-full px-3.5 py-2 text-[13px] text-[#DC2626] hover:bg-[#FEE2E2] flex items-center gap-2"
                              >
                                <Trash2 className="w-4 h-4 text-[#DC2626]" />
                                <span>Delete Resume</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Expanded Details Section when View action is active */}
              {isViewDetailsOpen && (
                <div
                  data-testid="resume-view-details"
                  className="p-5 border-t border-[#E2E8F0] space-y-4 bg-[#F8FAFC] animate-fadeIn"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <h4 className="text-[16px] font-bold text-[#0F172A]">
                        {candidate.name || "Candidate Profile"}
                      </h4>
                      {candidate.headline && (
                        <p className="text-[13px] font-medium text-[#2563EB]">
                          {candidate.headline}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[#475569] pt-1">
                        {candidate.location && (
                          <span className="flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5 text-[#94A3B8]" />
                            <span>{candidate.location}</span>
                          </span>
                        )}
                        {candidate.email && (
                          <span className="flex items-center gap-1">
                            <Mail className="w-3.5 h-3.5 text-[#94A3B8]" />
                            <span>{candidate.email}</span>
                          </span>
                        )}
                        {candidate.phone && (
                          <span className="flex items-center gap-1">
                            <Phone className="w-3.5 h-3.5 text-[#94A3B8]" />
                            <span>{candidate.phone}</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Quick ATS Export Actions */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => downloadAtsResumeDocx(candidate)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white border border-[#E2E8F0] hover:bg-[#F1F5F9] text-[#0F172A] text-[12px] font-semibold min-h-[36px] transition cursor-pointer shadow-2xs"
                        title="Export ATS-Friendly Word Document (.docx)"
                      >
                        <Download className="w-3.5 h-3.5 text-[#2563EB]" />
                        <span>Export Word (.docx)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadAtsResumeText(candidate)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white border border-[#E2E8F0] hover:bg-[#F1F5F9] text-[#0F172A] text-[12px] font-semibold min-h-[36px] transition cursor-pointer shadow-2xs"
                        title="Export Plain Text (.txt)"
                      >
                        <FileText className="w-3.5 h-3.5 text-[#475569]" />
                        <span>Export Text</span>
                      </button>
                    </div>
                  </div>

                  {/* Quick metrics counters */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-[#E2E8F0]">
                    <div className="p-2.5 rounded-[12px] bg-white border border-[#E2E8F0]">
                      <span className="text-[11px] text-[#475569] font-medium">Skills Identified</span>
                      <p className="text-[14px] font-bold text-[#0F172A]">{candidate.skills?.length || 0}</p>
                    </div>
                    <div className="p-2.5 rounded-[12px] bg-white border border-[#E2E8F0]">
                      <span className="text-[11px] text-[#475569] font-medium">Work History</span>
                      <p className="text-[14px] font-bold text-[#0F172A]">{candidate.experience?.length || 0} roles</p>
                    </div>
                    <div className="p-2.5 rounded-[12px] bg-white border border-[#E2E8F0]">
                      <span className="text-[11px] text-[#475569] font-medium">Education</span>
                      <p className="text-[14px] font-bold text-[#0F172A]">{candidate.education?.length || 0} entries</p>
                    </div>
                    <div className="p-2.5 rounded-[12px] bg-white border border-[#E2E8F0]">
                      <span className="text-[11px] text-[#475569] font-medium">Status</span>
                      <p className="text-[14px] font-bold text-[#166534]">Confirmed</p>
                    </div>
                  </div>

                  {/* Top Skills Preview */}
                  {candidate.skills && candidate.skills.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                        Extracted Core Competencies
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {candidate.skills.slice(0, 12).map((skill, idx) => (
                          <span
                            key={idx}
                            className="text-[12px] bg-white text-[#475569] px-2.5 py-0.5 rounded-full border border-[#E2E8F0]"
                          >
                            {skill}
                          </span>
                        ))}
                        {candidate.skills.length > 12 && (
                          <span className="text-[12px] bg-white text-[#475569] px-2.5 py-0.5 rounded-full border border-[#E2E8F0]">
                            +{candidate.skills.length - 12} more
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* =============================================================== */
          /* EMPTY STATE: centred icon, one line, upload button               */
          /* =============================================================== */
          readFailed ? (
          <div data-testid="resume-read-failed" className="bg-white rounded-2xl ring-1 ring-slate-200 p-5 sm:p-6 max-w-xl mx-auto space-y-4" role="alert">
            <h2 className="text-lg font-bold">Couldn&apos;t load your resume</h2>
            <p className="text-sm text-slate-600">Something went wrong reading your saved resume. Your resume is still there; it just did not load.</p>
            <button
              type="button"
              data-testid="resume-read-retry"
              onClick={() => {
                if (!user) return;
                setLoading(true);
                void loadData(user.id);
              }}
              className="min-h-[44px] px-5 py-2 rounded-full bg-blue-600 text-white font-semibold"
            >
              Try again
            </button>
          </div>
          ) : (
          <div data-testid="resume-empty-state" className="bg-white rounded-2xl ring-1 ring-slate-200 p-5 sm:p-6 max-w-xl mx-auto space-y-4">
            {storedResumeFile ? (
              <>
                <h2 className="text-lg font-bold">
                  {onboardingResumeUsable ? "Your resume is read" : "Your resume file is uploaded"}
                </h2>
                <p className="text-sm text-slate-600" data-testid="resume-empty-status">
                  {onboardingResumeUsable
                    ? "We read this file when you uploaded it during setup, and your matches are scored from what we read. Upload a new file any time to review and replace it."
                    : "The file is saved, but its details were not confirmed, so nothing is filled in yet. Upload it again to review the details and press Confirm & save."}
                </p>
              </>
            ) : (
              <>
                <h2 className="text-lg font-bold">Add your resume</h2>
                <p className="text-sm text-slate-600">Upload a file or enter your details.</p>
              </>
            )}
            <div className="flex flex-col sm:flex-row gap-3">
              <button
                type="button"
                data-testid="empty-upload-resume-button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isParsing}
                aria-busy={isParsing}
                className="min-h-[44px] px-5 py-2 rounded-full bg-blue-600 text-white font-semibold disabled:opacity-60 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
              >
                {isParsing && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />}
                {/* Same rule as the pill in the candidate row, and the same reason: this page stores one resume per
                    account. A reader who has a file saved but unconfirmed is replacing it, and the empty state already
                    says so in its heading ("Your resume file is uploaded") - the control now agrees with it instead of
                    inviting an upload that overwrites. */}
                {isParsing ? "Uploading..." : storedResumeFile ? "Replace resume" : "Upload resume"}
              </button>
              <button type="button" onClick={() => router.push("/resume/manual")} disabled={isParsing} className="min-h-[44px] px-5 py-2 rounded-full border border-slate-300 font-semibold disabled:opacity-60">Fill manually</button>
            </div>
            {/* The parse's own status line ("Reading your resume...") lives in ResumeUploadAndConfirm, which renders
                as soon as a file is chosen; this card only needs to stop inviting a second upload and show it is busy. */}
            <p className="text-xs text-slate-500">
              {RESUME_FORMATS_COPY}. Up to {Math.round(MAX_RESUME_UPLOAD_BYTES / (1024 * 1024))}MB.
            </p>
          </div>
          )
        )}

      </div>

      
      {/* =================================================================== */}
      {/* RENAME RESUME MODAL                                                 */}
      {/* =================================================================== */}
      {isRenameModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="rename-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/60 backdrop-blur-xs animate-fadeIn"
        >
          <div className="bg-white rounded-[20px] ring-1 ring-[#E2E8F0] p-6 max-w-md w-full shadow-[0_16px_48px_rgba(15,23,42,0.18)] space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
              <h3 id="rename-modal-title" className="text-[16px] font-bold text-[#0F172A]">
                Rename Resume
              </h3>
              <button
                type="button"
                onClick={() => setIsRenameModalOpen(false)}
                aria-label="Close rename dialog"
                className="text-[#475569] hover:text-[#0F172A] p-1 rounded-full cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="resume-rename-input" className="text-[13px] font-semibold text-[#0F172A]">
                Resume Name
              </label>
              <input
                id="resume-rename-input"
                type="text"
                value={renameInput}
                onChange={(e) => setRenameInput(e.target.value)}
                placeholder="e.g. Senior Software Engineer"
                className="w-full text-[14px] px-4 py-2.5 min-h-[44px] rounded-full border border-[#CBD5E1] bg-[#F1F5F9] focus:bg-white text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD] transition-colors"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setIsRenameModalOpen(false)}
                className="px-4 py-2 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] text-[13px] font-semibold min-h-[44px] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveRename}
                className="px-5 py-2 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] active:bg-[#1E40AF] text-white text-[13px] font-bold min-h-[44px] cursor-pointer"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      <input ref={fileInputRef} type="file" accept={RESUME_ACCEPT_ATTR} aria-label="Choose resume file" className="hidden" onChange={event => { const file = event.target.files?.[0]; if (file) setSelectedFile(file); event.target.value = ""; }} />
      {selectedFile && <section aria-label="Review uploaded resume" className="w-full max-w-4xl mx-auto px-4 py-4">
        <ResumeUploadAndConfirm key={`${selectedFile.name}-${selectedFile.lastModified}-${selectedFile.size}`} reviewOnly selectedFile={selectedFile} isPro={isProDefinitive ? isPro : undefined} onProfileConfirmed={handleProfileConfirmed} onParsingChange={setIsParsing} />
      </section>}

      </div>

      <ConfirmDialog
        open={confirmingDeleteFacts}
        testId="confirm-delete-resume-facts"
        title="Delete your resume facts?"
        message="Are you sure you want to delete your confirmed resume facts? This will reset all personalized match scores."
        confirmLabel="Delete"
        destructive
        onCancel={() => setConfirmingDeleteFacts(false)}
        onConfirm={() => {
          setConfirmingDeleteFacts(false);
          void handleDeleteProfile();
        }}
      />
    </LoggedInAppShell>
  );
}
