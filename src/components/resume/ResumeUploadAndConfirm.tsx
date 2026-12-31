"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  UploadCloud,
  FileText,
  CheckCircle2,
  AlertTriangle,
  Plus,
  Trash2,
  Download,
  Sparkles,
  ArrowRight,
  RefreshCw,
  Building,
  Briefcase,
  GraduationCap,
  Award,
  Calendar,
  Check,
  FileCheck,
  ShieldCheck,
  Info,
  Edit3,
} from "lucide-react";
import {
  CandidateProfile,
  WorkExperienceItem,
  EducationItem,
  ParsedResumeResult,
} from "@/lib/resume/types";
import { extractTextFromFile, parseResumeText, getSampleCandidateProfile, validateResumeUploadFile, RESUME_ACCEPT_ATTR } from "@/lib/resume/parser";
import { unionSectionSkills } from "@/lib/resume/skillsSectionUnion";
import { resumeUploadCompleted, resumeUploadFailed, resumeUploadStarted } from "@/lib/analytics/resumeUploadEvents";
import { phCapture } from "@/lib/analytics/posthog";
import {
  getCandidateProfile,
  saveCandidateProfileToSupabase,
} from "@/lib/resume/storage";
import {
  downloadAtsResumeDocx,
  downloadAtsResumeText,
} from "@/lib/resume/tailor";
import { extractResumeFactsWithGroq, getGroqApiKey } from "@/lib/ai/groq";
import { getProAccessStatus } from "@/lib/billing/subscription";
import Link from "next/link";

export interface ResumeUploadAndConfirmProps {
  onProfileConfirmed?: (profile: CandidateProfile) => void;
  /** Called whenever the parse starts or stops, so the surface that owns the upload button can show a busy state. */
  onParsingChange?: (parsing: boolean) => void;
  isPro?: boolean;
  selectedFile?: File | null;
  manualEntry?: boolean;
  reviewOnly?: boolean;
}

export default function ResumeUploadAndConfirm({
  onProfileConfirmed,
  onParsingChange,
  isPro,
  selectedFile = null,
  manualEntry = false,
  reviewOnly = false,
}: ResumeUploadAndConfirmProps = {}) {
  const [isProUser, setIsProUser] = useState<boolean | null>(
    typeof isPro === "boolean" ? isPro : null
  );

  useEffect(() => {
    if (typeof isPro === "boolean") {
      setIsProUser(isPro);
    } else {
      getProAccessStatus()
        .then((res) => setIsProUser(res.isDefinitive === false ? null : res.isPro))
        .catch(() => setIsProUser(null));
    }
  }, [isPro]);
  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [isLoadingProfile, setIsLoadingProfile] = useState(true);
  const [isParsing, setIsParsing] = useState(false);
  // Owner, 15 Dec: on the resume page the reader picked a file and the screen did not change until the review
  // appeared - no spinner, no busy button, nothing to say a parse was running. The parent owns that card and the
  // button that opens the picker, so it has to know: every flip is reported, including the initial false.
  useEffect(() => { onParsingChange?.(isParsing); }, [isParsing, onParsingChange]);
  const [parseError, setParseError] = useState<string | null>(null);
  // Owner report 11 Dec: a failed save only reached console.warn, so a user whose row did not save saw an empty
  // resume page with no error anywhere. The failure is now shown in the same flow, next to the button that failed.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaved, setIsSaved] = useState(false);
  const [showExports, setShowExports] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [newSkillInput, setNewSkillInput] = useState("");
  const [newCertInput, setNewCertInput] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pastedText, setPastedText] = useState("");
  const [initialProfileStr, setInitialProfileStr] = useState<string>("");
  const [showReplaceUpload, setShowReplaceUpload] = useState(false);
  // Set when the AI step failed and the review is showing the parser's own read: the text to try again with, the
  // parser's profile, and what was put on screen (so a retry can tell the reader's edits from it).
  const [aiFailedRead, setAiFailedRead] = useState<{ text: string; base: CandidateProfile; shown: CandidateProfile } | null>(null);
  const [isRetryingAi, setIsRetryingAi] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
  const parsedFileRef = useRef<File | null>(null);
  const focusedFileRef = useRef<File | null>(null);

  // Load existing profile on mount
  useEffect(() => {
    getCandidateProfile().then((p) => {
      setProfile(p || (manualEntry ? { name: "", email: "", phone: "", location: "", headline: "", summary: "", skills: [], experience: [], education: [], certifications: [], rawText: "", updatedAt: new Date().toISOString() } : null));
      if (p) {
        setInitialProfileStr(JSON.stringify(p));
      }
      setIsLoadingProfile(false);
    }).catch(() => {
      setIsLoadingProfile(false);
    });
  }, [manualEntry]);

  // The model's answer replaces the scan's skills rather than adding to them, so the document's own section is put back
  // on top. `failed` is what the review screen could not tell before: a failed step hands back the parser's profile.
  const readWithAi = async (text: string, base: CandidateProfile) => {
    let failed = false;
    const facts = await extractResumeFactsWithGroq(text, base, () => { failed = true; });
    return { facts: unionSectionSkills(facts, text), failed };
  };

  const handleRetryAi = async () => {
    if (!aiFailedRead) return;
    const { text, base, shown } = aiFailedRead;
    setIsRetryingAi(true);
    try {
      const ai = await readWithAi(text, base);
      if (ai.failed) return;
      setProfile((current) => {
        // Another document, the sample or a blank form is on screen by now: this answer is not about it.
        if (!current || current.rawText !== shown.rawText) return current;
        // Every field the reader changed since the first read stays as they left it.
        const edited = Object.entries(current).filter(([field, value]) => value !== shown[field as keyof CandidateProfile]);
        return { ...ai.facts, ...Object.fromEntries(edited) };
      });
      setAiFailedRead((latest) => (latest === aiFailedRead ? null : latest));
    } finally {
      setIsRetryingAi(false);
    }
  };

  // One entry per picked file, across every route into processFile (change, drop, and the restored pick below).
  const reportedPicksRef = useRef<Set<string>>(new Set());
  const processFile = async (file: File) => {
    if (reviewOnly) setProfile(null);
    const validation = validateResumeUploadFile(file);
    if (!validation.valid) {
      setParseError(validation.error || "Unsupported or invalid file.");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    setIsParsing(true);
    setParseError(null);
    setIsSaved(false);

    const reported = resumeUploadStarted(file, "profile", reportedPicksRef.current);
    try {
      const text = await extractTextFromFile(file);
      if (!text || text.trim().length < 40) {
        throw new Error(
          "Could not extract sufficient text from this file. Please ensure the document is not an image-only scan or password-protected."
        );
      }

      const parsed: ParsedResumeResult = parseResumeText(text);
      // Owner walk, 19 Dec: the scan above only knows the skills it has a word for, so a resume listing them under a
      // SKILLS heading lost the rest (five stored, seven listed). The document's own section is the authority.
      let profileResult = unionSectionSkills(parsed.profile, text);
      if (isProUser && getGroqApiKey()) {
        const ai = await readWithAi(text, parsed.profile);
        profileResult = ai.facts;
        setAiFailedRead(ai.failed ? { text, base: parsed.profile, shown: ai.facts } : null);
      }
      if (reviewOnly) parsedFileRef.current = file;
      // A parse that yields no skills is the one failure this screen cannot show by being empty: the box looks like a
      // field the reader has not filled in yet. Measured 22 Dec 2026 on two accounts, both times with a skills line
      // plainly in the document, and nothing on the account to inspect afterwards (the review path stores nothing
      // until Confirm). These three booleans are what tells the next occurrence apart: no text at all, text with a
      // skills heading whose items were not read, or text with a list-shaped line and no heading. No text and no
      // filename ever leave the browser.
      if (profileResult.skills.length === 0) {
        phCapture("resume_parse_zero_skills", {
          surface: "profile",
          chars: text.length,
          has_skills_heading: /^[ \t]*(?:technical[ \t]+|core[ \t]+|key[ \t]+)?skills\b/im.test(text),
          has_list_line: /[^\n]*[,|\u2022\u00b7;][^\n]*[,|\u2022\u00b7;][^\n]*/.test(text),
        });
      }
      setProfile(profileResult);
      if (reported) resumeUploadCompleted(true, "profile");
    } catch (err: any) {
      console.error("Resume parsing error:", err);
      const reason = err?.message || "Could not read this file. Try another file or enter your details manually.";
      setParseError(reason);
      if (reported) resumeUploadFailed(reason, file.type || "", "profile");
    } finally {
      setIsParsing(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const processedFile = useRef<File | null>(null);
  useEffect(() => {
    if (!isLoadingProfile && selectedFile && processedFile.current !== selectedFile) {
      processedFile.current = selectedFile;
      void processFile(selectedFile);
    }
  // Process each chosen File once, after initial profile loading cannot overwrite its parsed facts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFile, isLoadingProfile]);

  useEffect(() => {
    if (!reviewOnly || !selectedFile || isParsing || !profile || parsedFileRef.current !== selectedFile || focusedFileRef.current === selectedFile) return;
    const heading = reviewHeadingRef.current;
    if (!heading) return;
    focusedFileRef.current = selectedFile;
    heading.focus({ preventScroll: true });
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    heading.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }, [reviewOnly, selectedFile, isParsing, profile]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processFile(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await processFile(file);
    }
  };

  const handleParsePastedText = async () => {
    if (!pastedText.trim() || pastedText.trim().length < 40) {
      setParseError("Please paste at least 40 characters of resume text to extract facts.");
      return;
    }

    setIsParsing(true);
    setParseError(null);
    setIsSaved(false);

    try {
      const parsed: ParsedResumeResult = parseResumeText(pastedText);
      // The same union as the file path above (row 536, 28 Dec 2026): the scan only knows the skills it has a word for,
      // and pasted text that lists them under a SKILLS heading lost the rest - five stored against seven listed, the
      // identical defect the file path has carried the fix for since 19 Dec. One screen, two doors, one rule.
      let profileResult = unionSectionSkills(parsed.profile, pastedText);
      if (isProUser && getGroqApiKey()) {
        const ai = await readWithAi(pastedText, parsed.profile);
        profileResult = ai.facts;
        setAiFailedRead(ai.failed ? { text: pastedText, base: parsed.profile, shown: ai.facts } : null);
      }
      setProfile(profileResult);
      setShowPasteBox(false);
    } catch (err: any) {
      console.error("Resume parsing error:", err);
      setParseError(err?.message || "Failed to parse pasted text.");
    } finally {
      setIsParsing(false);
    }
  };

  const handleLoadSample = () => {
    const sample = getSampleCandidateProfile();
    setProfile(sample);
    setIsSaved(false);
    setParseError(null);
  };

  const handleManualEntry = () => {
    const emptyProfile: CandidateProfile = {
      name: "",
      email: "",
      phone: "",
      location: "",
      headline: "",
      summary: "",
      skills: [],
      experience: [], // ZERO defaults, empty is allowed
      education: [],  // ZERO defaults, empty is allowed
      certifications: [],
      rawText: "",
      updatedAt: new Date().toISOString(),
    };
    setProfile(emptyProfile);
    setIsSaved(false);
    setParseError(null);
  };

  // Skill manipulations
  const handleAddSkill = () => {
    if (!newSkillInput.trim() || !profile) return;
    const clean = newSkillInput.trim();
    if (!profile.skills.some((s) => s.toLowerCase() === clean.toLowerCase())) {
      setProfile({
        ...profile,
        skills: [...profile.skills, clean],
      });
    }
    setNewSkillInput("");
  };

  const handleRemoveSkill = (skillToRemove: string) => {
    if (!profile) return;
    setProfile({
      ...profile,
      skills: profile.skills.filter((s) => s !== skillToRemove),
    });
  };

  // Certification manipulations
  const handleAddCert = () => {
    if (!newCertInput.trim() || !profile) return;
    const clean = newCertInput.trim();
    if (!profile.certifications.some((c) => c.toLowerCase() === clean.toLowerCase())) {
      setProfile({
        ...profile,
        certifications: [...profile.certifications, clean],
      });
    }
    setNewCertInput("");
  };

  const handleRemoveCert = (certToRemove: string) => {
    if (!profile) return;
    setProfile({
      ...profile,
      certifications: profile.certifications.filter((c) => c !== certToRemove),
    });
  };

  // Experience manipulations
  const handleUpdateExperience = (
    index: number,
    field: keyof WorkExperienceItem,
    value: any
  ) => {
    if (!profile) return;
    const updated = [...profile.experience];
    updated[index] = { ...updated[index], [field]: value };
    // If user edited dates or company, auto-clear needsReview if both are filled
    if (field === "startDate" || field === "endDate" || field === "company") {
      const exp = updated[index];
      if (exp.company && exp.startDate && exp.role) {
        exp.needsReview = false;
      }
    }
    setProfile({ ...profile, experience: updated });
  };

  const handleToggleExpReview = (index: number) => {
    if (!profile) return;
    const updated = [...profile.experience];
    updated[index].needsReview = !updated[index].needsReview;
    setProfile({ ...profile, experience: updated });
  };

  const handleAddExperience = () => {
    if (!profile) return;
    const newExp: WorkExperienceItem = {
      id: `exp-${Date.now()}`,
      company: manualEntry ? "" : "Company Name",
      role: manualEntry ? "" : "Software Engineer",
      startDate: manualEntry ? "" : "2023",
      endDate: manualEntry ? "" : "Present",
      bullets: manualEntry ? [] : ["Built scalable backend services and UI features."],
      needsReview: false,
    };
    setProfile({
      ...profile,
      experience: [newExp, ...profile.experience],
    });
  };

  const handleRemoveExperience = (index: number) => {
    if (!profile) return;
    const updated = profile.experience.filter((_, i) => i !== index);
    setProfile({ ...profile, experience: updated });
  };

  // Education manipulations
  const handleUpdateEducation = (
    index: number,
    field: keyof EducationItem,
    value: any
  ) => {
    if (!profile) return;
    const updated = [...profile.education];
    updated[index] = { ...updated[index], [field]: value };
    if (updated[index].institution && updated[index].degree && updated[index].year) {
      updated[index].needsReview = false;
    }
    setProfile({ ...profile, education: updated });
  };

  const handleAddEducation = () => {
    if (!profile) return;
    const newEdu: EducationItem = {
      id: `edu-${Date.now()}`,
      degree: manualEntry ? "" : "Bachelor of Science in Computer Science",
      institution: manualEntry ? "" : "University Name",
      year: manualEntry ? "" : "2022",
      needsReview: false,
    };
    setProfile({
      ...profile,
      education: [newEdu, ...profile.education],
    });
  };

  const handleRemoveEducation = (index: number) => {
    if (!profile) return;
    const updated = profile.education.filter((_, i) => i !== index);
    setProfile({ ...profile, education: updated });
  };

  // Save confirmed facts
  const handleSaveConfirmedProfile = async () => {
    if (!profile) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      const confirmedProfile: CandidateProfile = {
        ...profile,
        confirmedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await saveCandidateProfileToSupabase(confirmedProfile);
      setProfile(confirmedProfile);
      setInitialProfileStr(JSON.stringify(confirmedProfile));
      if (onProfileConfirmed) {
        onProfileConfirmed(confirmedProfile);
      }
      setIsSaved(true);
      setTimeout(() => setIsSaved(false), 4000);
    } catch (err: any) {
      console.warn("Error saving profile", err);
      setSaveError(
        typeof err?.message === "string" && err.message.trim()
          ? err.message
          : "We could not save your resume. Nothing was lost - try again, and if it keeps failing your details are still on this page."
      );
    } finally {
      setIsSaving(false);
    }
  };

  // Two different problems, so two different instructions (owner 9 Dec): a position flagged here is
  // usually a line that also named a degree, kept as a position rather than dropped, while an education
  // entry is flagged for its dates or institution. One sentence for both pointed the user at the wrong
  // thing on a correct "MSc Physics Faculty" row.
  const countNeedsReview = () => {
    if (!profile) return 0;
    const expUnclear = profile.experience.filter((e) => e.needsReview).length;
    const eduUnclear = profile.education.filter((e) => e.needsReview).length;
    return expUnclear + eduUnclear;
  };

  const needsReviewPositions = profile ? profile.experience.filter((e) => e.needsReview).length : 0;
  const needsReviewEducation = profile ? profile.education.filter((e) => e.needsReview).length : 0;
  const needsReviewTotal = countNeedsReview();
  const isDirty = Boolean(
    profile &&
    initialProfileStr &&
    JSON.stringify(profile) !== initialProfileStr
  );
  // An unconfirmed parse is dropped without a word when the reader reloads, closes the tab or leaves for another site:
  // the file is gone, the saved profile is unchanged, and the "Unsaved changes" banner cannot follow them out (live
  // walk, 23 Dec 2026). An in-app route change is NOT covered - beforeunload does not fire for one - so this guard is
  // exactly as wide as the browser event it uses, and the comment says so rather than claiming the wider thing. The
  // browser's own leave prompt is the smallest honest guard here - it is not a draft, and it does not claim anything
  // was saved. Armed for an unconfirmed parse as well as for edits: a first upload has no saved profile to differ
  // from, so the comparison above calls it clean, and that is the case that loses the most.
  const guardLeave = isDirty || Boolean(profile && !profile.confirmedAt);
  useEffect(() => {
    if (!guardLeave) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older browsers read the return value; Chrome and Safari show their own wording regardless.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [guardLeave]);

  const hasConfirmedFacts = Boolean(profile && profile.confirmedAt);

  const renderDropzoneContent = () => (
    <div className="max-w-2xl mx-auto text-center space-y-4">
      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-100">
        <Sparkles className="w-3.5 h-3.5 text-blue-600" />
        <span>Structured Fact Extraction</span>
      </div>

      <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
        {hasConfirmedFacts ? "Replace or Re-upload Resume File" : "Upload Your Resume"}
      </h2>

      <p className="text-sm text-slate-600 leading-relaxed max-w-xl mx-auto">
        Upload your existing resume in <strong>PDF</strong> or <strong>DOCX</strong> format. We extract verified skills, job timelines, and education. We never invent facts—any unclear lines are flagged for your confirmation.
      </p>

      {/* Hidden File Input */}
      <input
        ref={fileInputRef}
        type="file"
        aria-label="Upload resume file"
        accept={RESUME_ACCEPT_ATTR}
        onChange={handleFileUpload}
        className="hidden"
        id="resume-file-input"
      />

      {/* Dropzone Container */}
      <div
        onClick={() => fileInputRef.current?.click()}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`mt-6 border-2 border-dashed ${
          isDragging ? "border-blue-500 bg-blue-100/50" : "border-blue-200 hover:border-blue-400 bg-blue-50/40 hover:bg-blue-50/70"
        } rounded-2xl p-8 sm:p-10 cursor-pointer transition-all flex flex-col items-center justify-center gap-3 text-center group`}
      >
        <div className="w-14 h-14 rounded-2xl bg-blue-600 text-white flex items-center justify-center shadow-md group-hover:scale-105 transition-transform">
          {isParsing ? (
            <RefreshCw className="w-6 h-6 animate-spin" />
          ) : (
            <UploadCloud className="w-7 h-7" />
          )}
        </div>

        <div className="space-y-1">
          <span className="text-sm sm:text-base font-bold text-slate-800">
            {isParsing ? "Parsing Document Facts..." : isDragging ? "Drop resume file here" : "Click or drag resume here to upload"}
          </span>
          <p className="text-xs text-slate-500">
            Supports PDF (.pdf), Microsoft Word (.docx), or Text (.txt) up to 10MB
          </p>
        </div>
      </div>

      {parseError && (
        <div role="alert" className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-left">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
            <span>{parseError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setParseError(null);
              fileInputRef.current?.click();
            }}
            className="px-3 py-1.5 min-h-[36px] bg-amber-200 hover:bg-amber-300 active:scale-[0.98] rounded-lg font-bold text-amber-900 transition cursor-pointer self-start sm:self-auto shrink-0"
          >
            Retry Upload
          </button>
        </div>
      )}

      <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={handleManualEntry}
          className="text-xs font-bold text-slate-700 hover:text-blue-600 hover:underline inline-flex items-center gap-1.5 cursor-pointer min-h-[44px] py-2 px-1"
        >
          <Edit3 className="w-3.5 h-3.5 text-blue-600" />
          <span>Skip & fill manually</span>
        </button>
        <span className="text-xs text-slate-400">•</span>
        <button
          type="button"
          onClick={() => setShowPasteBox(!showPasteBox)}
          className="text-xs font-semibold text-slate-600 hover:text-slate-800 hover:underline inline-flex items-center gap-1 cursor-pointer min-h-[44px] py-2 px-1"
        >
          <FileText className="w-3.5 h-3.5" />
          {showPasteBox ? "Hide Paste Box" : "Paste plain text"}
        </button>
        <span className="text-xs text-slate-400">•</span>
        <button
          type="button"
          onClick={handleLoadSample}
          className="text-xs font-semibold text-blue-600 hover:text-blue-800 hover:underline inline-flex items-center gap-1 cursor-pointer min-h-[44px] py-2 px-1"
        >
          <FileCheck className="w-3.5 h-3.5" />
          <span>Load Sample Resume</span>
        </button>
      </div>

      {showPasteBox && (
        <div className="mt-4 p-4 rounded-xl bg-slate-50 border border-slate-200 text-left space-y-3">
          <label className="block text-xs font-bold text-slate-700">
            Paste Resume Text
          </label>
          <textarea
            rows={6}
            value={pastedText}
            onChange={(e) => setPastedText(e.target.value)}
            placeholder="Paste your resume contents here (experience, skills, education)..."
            className="w-full text-xs font-mono p-3 rounded-lg border border-slate-300 focus:outline-blue-500 bg-white"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPasteBox(false)}
              className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-800 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleParsePastedText}
              disabled={isParsing || !pastedText.trim()}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 transition cursor-pointer"
            >
              {isParsing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
              Parse Pasted Text
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const renderFactReview = () => {
    if (!profile) return null;
    return (
      <div className={manualEntry ? "space-y-8" : "bg-white rounded-2xl p-6 sm:p-8 shadow-sm border border-slate-200 space-y-8 animate-fadeInUp"}>
        {/* Header & Verification Banner */}
        <div className="border-b border-slate-200 pb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              {!manualEntry && <h3 ref={reviewHeadingRef} tabIndex={-1} className="text-xl sm:text-2xl font-bold text-slate-900 focus:outline-none scroll-mt-24">
                Review resume details
              </h3>}
              {isDirty ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-300 animate-pulse">
                  <AlertTriangle className="w-3 h-3 text-amber-600" />
                  Unsaved Changes
                </span>
              ) : profile.confirmedAt ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                  <Check className="w-3 h-3 text-emerald-600" />
                  Confirmed
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-800">
                  Not saved
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              Review your details, then confirm and save.
            </p>
          </div>

          {/* ATS Download Quick Actions */}
          <div className="space-y-2">
            {(manualEntry || reviewOnly) && <button type="button" onClick={() => setShowExports(!showExports)} className="min-h-[44px] text-xs text-blue-700">{showExports ? "Hide exports" : "Export options"}</button>}
            <div className={`${(manualEntry || reviewOnly) && !showExports ? "hidden" : "flex"} flex-wrap items-center gap-2`}>
            <button
              type="button"
              onClick={() => downloadAtsResumeDocx(profile)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer"
              title="Download ATS-Friendly Word Document (.docx)"
            >
              <Download className="w-3.5 h-3.5 text-blue-600" />
              <span>Export ATS Word (.docx)</span>
            </button>
            <button
              type="button"
              onClick={() => downloadAtsResumeText(profile)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer"
              title="Download ATS Plain Text"
            >
              <FileText className="w-3.5 h-3.5 text-slate-600" />
              <span>Export Plain Text</span>
            </button>
            <Link
              href="/jobs"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition cursor-pointer"
              title="Score this verified resume against live jobs"
            >
              <Sparkles className="w-3.5 h-3.5 text-blue-200" />
              <span>Score this resume against jobs</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
            </div>
          </div>
        </div>

        {/* The AI step failed, so these details are the parser's read alone. Only over the document it failed on. The
            wording leaves out "AI": product pages may not carry it (test-launch-scope-controls 5.7). */}
        {aiFailedRead && aiFailedRead.shown.rawText === profile.rawText && (
          <div role="alert" data-testid="resume-ai-failed" className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>We couldn&apos;t finish reading your resume. These details come from a basic scan, so check for anything missing.</span>
            </div>
            <button
              type="button"
              onClick={handleRetryAi}
              disabled={isRetryingAi || isSaving}
              className="px-3.5 py-1.5 min-h-[44px] bg-amber-200 hover:bg-amber-300 disabled:opacity-50 text-amber-900 rounded-lg font-bold text-xs shrink-0 cursor-pointer self-start sm:self-auto"
            >
              {isRetryingAi ? "Trying again..." : "Try again"}
            </button>
          </div>
        )}

        {/* Unsaved Edits Attention Banner */}
        {isDirty && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>Unsaved changes. Confirm and save to update your scores.</span>
            </div>
            <button
              type="button"
              onClick={handleSaveConfirmedProfile}
              disabled={isSaving}
              className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-bold text-xs shrink-0 cursor-pointer self-start sm:self-auto shadow-2xs"
            >
              {isSaving ? "Saving..." : "Save Edits Now"}
            </button>
          </div>
        )}

        {/* Attention Banner if items need review */}
        {needsReviewTotal > 0 && (
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs sm:text-sm flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 shrink-0 text-amber-600 mt-0.5" />
            <div>
              <strong className="font-bold">
                {needsReviewTotal} item{needsReviewTotal > 1 ? "s" : ""} need{needsReviewTotal === 1 ? "s" : ""} review:
              </strong>{" "}
              {needsReviewPositions > 0 && (
                <>
                  Check the job title, dates and company name on{" "}
                  {needsReviewPositions === 1 ? "the flagged position" : "the flagged positions"}. If this is actually a
                  degree, delete it.
                </>
              )}{" "}
              {needsReviewEducation > 0 && (
                <>
                  Check the dates and institution on {needsReviewEducation === 1 ? "the flagged education entry" : "the flagged education entries"}.
                </>
              )}
            </div>
          </div>
        )}

          {/* Section 1: Personal Details */}
          <div className="space-y-4">
            <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
              1. Candidate Information
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                <input
                  aria-label="Full Name"
                  type="text"
                  value={profile.name}
                  onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                  className="w-full text-sm px-3.5 py-2.5 rounded-xl border border-slate-300 focus:outline-blue-500 bg-white"
                  placeholder="e.g. Alex Johnson"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input
                  aria-label="Email"
                  type="email"
                  value={profile.email}
                  onChange={(e) => setProfile({ ...profile, email: e.target.value })}
                  className="w-full text-sm px-3.5 py-2.5 rounded-xl border border-slate-300 focus:outline-blue-500 bg-white"
                  placeholder="alex@example.com"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                <input
                  aria-label="Phone"
                  type="text"
                  value={profile.phone}
                  onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                  className="w-full text-sm px-3.5 py-2.5 rounded-xl border border-slate-300 focus:outline-blue-500 bg-white"
                  placeholder="+1 (555) 000-0000"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Location / Timezone</label>
                <input
                  aria-label="Location / Timezone"
                  type="text"
                  value={profile.location || ""}
                  onChange={(e) => setProfile({ ...profile, location: e.target.value })}
                  className="w-full text-sm px-3.5 py-2.5 rounded-xl border border-slate-300 focus:outline-blue-500 bg-white"
                  placeholder="Remote / San Francisco, CA"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
              <div className="sm:col-span-1">
                <label className="block text-xs font-medium text-slate-700 mb-1">Target Headline / Title</label>
                <input
                  aria-label="Target Headline / Title"
                  type="text"
                  value={profile.headline}
                  onChange={(e) => setProfile({ ...profile, headline: e.target.value })}
                  className="w-full text-sm px-3.5 py-2.5 rounded-xl border border-slate-300 focus:outline-blue-500 bg-white"
                  placeholder="e.g. Senior Full-Stack Engineer"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Professional Summary</label>
                <textarea
                  rows={2}
                  value={profile.summary}
                  onChange={(e) => setProfile({ ...profile, summary: e.target.value })}
                  className="w-full text-sm px-3.5 py-2 rounded-xl border border-slate-300 focus:outline-blue-500 bg-white resize-none"
                  placeholder="Brief summary of engineering background..."
                />
              </div>
            </div>
          </div>

          {/* Section 2: Skills Taxonomy */}
          <div className="space-y-4 pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                2. Extracted Technical Skills ({profile.skills.length})
              </h4>
              <span className="text-[11px] text-slate-400">Used for match scoring</span>
            </div>

            <div className="flex flex-wrap gap-2 p-4 bg-slate-50 rounded-xl border border-slate-200 min-h-[60px]">
              {profile.skills.map((skill) => (
                <span
                  key={skill}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold bg-white text-slate-800 border border-slate-300 shadow-2xs group"
                >
                  <span>{skill}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveSkill(skill)}
                    className="text-slate-400 hover:text-red-500 transition cursor-pointer"
                    title={`Remove ${skill}`}
                  >
                    ×
                  </button>
                </span>
              ))}

              {/* An empty box is not an answer. Measured 22 Dec 2026: a plain-text PDF listing nine skills reached this
                  screen with none of them here, and the box said only "No skills added yet" - which reads as a blank
                  field the reader forgot, not as a file we could not read skills out of. Skills are what the match
                  score is built from, so the empty case says what happened. */}
              {profile.skills.length === 0 && (
                <span role="status" data-testid="skills-empty-note" className="text-xs text-amber-700 italic">
                  {parsedFileRef.current || selectedFile
                    ? /^[ \t]*(?:technical[ \t]+|core[ \t]+|key[ \t]+)?skills\b/im.test(profile.rawText || "")
                      ? "Your file has a skills section, but we couldn't read the skills out of it. Add the ones you use below - your match score is built from them."
                      : "We couldn't find a skills list in this file. Your match score is built from skills, so add the ones you use below."
                    : "No skills added yet. Type below to add."}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 max-w-sm">
              <input
                type="text"
                aria-label="Add skill"
                value={newSkillInput}
                onChange={(e) => setNewSkillInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAddSkill())}
                placeholder="Add skill (e.g. Docker, Rust, GraphQL)"
                className="text-xs px-3.5 py-2.5 min-h-[44px] rounded-xl border border-slate-300 focus:outline-blue-500 bg-white flex-1"
              />
              <button
                type="button"
                onClick={handleAddSkill}
                className="px-4 py-2.5 min-h-[44px] rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 active:scale-[0.98] transition-all duration-150 cursor-pointer flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>

          </div>

          {/* Section 3: Work Experience Timeline */}
          <div className="space-y-4 pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                3. Experience ({profile.experience.length})
              </h4>
              <button
                type="button"
                onClick={handleAddExperience}
                className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Position</span>
              </button>
            </div>

            <div className="space-y-4">
              {profile.experience.map((exp, idx) => (
                <div
                  key={exp.id || idx}
                  className={`p-4 sm:p-5 rounded-xl border transition-all ${
                    exp.needsReview
                      ? "bg-amber-50/40 border-amber-300"
                      : "bg-slate-50/60 border-slate-200"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2">
                      <Briefcase className="w-4 h-4 text-slate-500" />
                      <span className="text-xs font-bold text-slate-700">Position #{idx + 1}</span>
                      {exp.needsReview && (
                        <button
                          type="button"
                          onClick={() => handleToggleExpReview(idx)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-200 text-amber-900 cursor-pointer hover:bg-amber-300"
                          title="Click to mark confirmed"
                        >
                          <AlertTriangle className="w-3 h-3 text-amber-700" />
                          <span>Needs Review (Click to Confirm)</span>
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveExperience(idx)}
                      className="text-slate-400 hover:text-red-500 text-xs p-1 cursor-pointer"
                      title="Remove position"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Owner, 12 Dec: a guessed company/role order must say so, not look confident. */}
                  {exp.needsReview && exp.reviewNote && (
                    <p className="mb-3 -mt-1 text-[11px] font-semibold text-amber-800">{exp.reviewNote}</p>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Company</label>
                      <input
                        aria-label="Company"
                        type="text"
                        value={exp.company}
                        onChange={(e) => handleUpdateExperience(idx, "company", e.target.value)}
                        className="w-full text-xs px-3 py-2 rounded-lg border border-slate-300 focus:outline-blue-500 bg-white"
                        placeholder="Company Name"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Role / Title</label>
                      <input
                        aria-label="Role / Title"
                        type="text"
                        value={exp.role}
                        onChange={(e) => handleUpdateExperience(idx, "role", e.target.value)}
                        className="w-full text-xs px-3 py-2 rounded-lg border border-slate-300 focus:outline-blue-500 bg-white"
                        placeholder="e.g. Senior Frontend Engineer"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Start Date</label>
                      <input
                        aria-label="Start Date"
                        type="text"
                        value={exp.startDate}
                        onChange={(e) => handleUpdateExperience(idx, "startDate", e.target.value)}
                        className="w-full text-xs px-3 py-2 rounded-lg border border-slate-300 focus:outline-blue-500 bg-white"
                        placeholder="e.g. Jan 2022"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">End Date</label>
                      <input
                        aria-label="End Date"
                        type="text"
                        value={exp.endDate}
                        onChange={(e) => handleUpdateExperience(idx, "endDate", e.target.value)}
                        className="w-full text-xs px-3 py-2 rounded-lg border border-slate-300 focus:outline-blue-500 bg-white"
                        placeholder="e.g. Present"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Key Responsibilities & Impact (1 bullet per line)
                    </label>
                    <textarea
                      rows={2}
                      value={(exp.bullets || []).join("\n")}
                      onChange={(e) =>
                        handleUpdateExperience(
                          idx,
                          "bullets",
                          e.target.value.split("\n").filter((l) => l.trim().length > 0)
                        )
                      }
                      className="w-full text-xs px-3 py-2 rounded-lg border border-slate-300 focus:outline-blue-500 bg-white"
                      placeholder="Enter bullets (one per line)..."
                    />
                  </div>
                </div>
              ))}
              {profile.experience.length === 0 && (
                <div className="p-4 rounded-xl border border-dashed border-slate-300 bg-slate-50/80 text-center space-y-1">
                  <p className="text-xs font-medium text-slate-700">No experience added.</p>
                  <p className="text-[11px] text-slate-500">
                    Add a position, or leave blank.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Section 4: Education & Certifications */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-slate-100">
            {/* Education */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                  4. Education ({profile.education.length})
                </h4>
                <button
                  type="button"
                  onClick={handleAddEducation}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-800 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add Degree</span>
                </button>
              </div>

              {profile.education.length === 0 && (
                <div className="p-4 rounded-xl border border-dashed border-slate-300 bg-slate-50/80 text-center space-y-1">
                  <p className="text-xs font-medium text-slate-700">No education added.</p>
                  <p className="text-[11px] text-slate-500">
                    Add a degree, or leave blank.
                  </p>
                </div>
              )}

              <div className="space-y-3">
                {profile.education.map((edu, idx) => (
                  <div
                    key={edu.id || idx}
                    className={`p-3.5 rounded-xl border ${
                      edu.needsReview ? "bg-amber-50/50 border-amber-300" : "bg-slate-50 border-slate-200"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-1.5">
                        <GraduationCap className="w-3.5 h-3.5 text-slate-500" />
                        <span className="text-[11px] font-bold text-slate-700">Degree #{idx + 1}</span>
                      </div>
                      <button
                        aria-label="Remove education entry"
                        type="button"
                        onClick={() => handleRemoveEducation(idx)}
                        className="text-slate-400 hover:text-red-500 text-xs cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>

                    <div className="space-y-2">
                      <input
                        type="text"
                        aria-label="Degree / Major"
                        value={edu.degree}
                        onChange={(e) => handleUpdateEducation(idx, "degree", e.target.value)}
                        placeholder="Degree / Major"
                        className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          aria-label="Institution"
                          value={edu.institution}
                          onChange={(e) => handleUpdateEducation(idx, "institution", e.target.value)}
                          placeholder="Institution"
                          className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                        />
                        <input
                          type="text"
                          aria-label="Graduation Year"
                          value={edu.year}
                          onChange={(e) => handleUpdateEducation(idx, "year", e.target.value)}
                          placeholder="Graduation Year"
                          className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Certifications */}
            <div className="space-y-3">
              <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                5. Certifications ({profile.certifications.length})
              </h4>

              <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 min-h-[100px] flex flex-wrap gap-2">
                {profile.certifications.map((cert) => (
                  <span
                    key={cert}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white text-slate-800 border border-slate-200 shadow-2xs"
                  >
                    <Award className="w-3 h-3 text-amber-500" />
                    <span>{cert}</span>
                    <button
                      aria-label={`Remove certification ${cert}`}
                      type="button"
                      onClick={() => handleRemoveCert(cert)}
                      className="text-slate-400 hover:text-red-500 cursor-pointer"
                    >
                      ×
                    </button>
                  </span>
                ))}
                {profile.certifications.length === 0 && (
                  <span className="text-xs text-slate-400 italic">No certifications listed</span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label="Add certification"
                  value={newCertInput}
                  onChange={(e) => setNewCertInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAddCert())}
                  placeholder="e.g. AWS Certified Solutions Architect"
                  className="text-xs px-3.5 py-2.5 min-h-[44px] rounded-xl border border-slate-300 bg-white flex-1 focus:outline-blue-500"
                />
                <button
                  type="button"
                  onClick={handleAddCert}
                  className="px-4 py-2.5 min-h-[44px] rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 active:scale-[0.98] transition-all duration-150 cursor-pointer"
                >
                  Add
                </button>
              </div>

            </div>
          </div>

          {/* Confirm & Save Actions (Sticky on Mobile) */}
          <div className={`pt-4 border-t border-slate-200 bg-white/95 py-3 ${manualEntry || reviewOnly ? "" : "sticky bottom-0 backdrop-blur-xs -mx-6 sm:mx-0 px-6 sm:px-0"}`}>
            {saveError && (
              <div
                data-testid="resume-save-failed"
                role="alert"
                className="mb-3 p-3 rounded-xl bg-red-50 border border-red-200 text-red-900 text-xs flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{saveError}</span>
              </div>
            )}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="text-xs text-slate-500 text-center sm:text-left">
                {isSaved ? (
                  <span className="text-emerald-600 font-bold flex items-center gap-1 justify-center sm:justify-start">
                    <CheckCircle2 className="w-4 h-4" />
                    Resume saved.
                  </span>
                ) : (
                  <span>
                    Confirm details to update your match scores.
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={handleSaveConfirmedProfile}
                  disabled={isSaving}
                  className="w-full sm:w-auto px-6 py-3.5 min-h-[44px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-xl font-bold text-sm shadow-md transition cursor-pointer flex items-center justify-center gap-2"
                >
                  {isSaving ? (
                    <span>Saving Profile...</span>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4 text-blue-200" />
                      <span>Confirm & save</span>
                    </>
                  )}
                </button>

                <Link
                  href="/jobs"
                  className="hidden sm:inline-flex items-center gap-1.5 px-5 py-3.5 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 font-bold text-sm text-blue-700 transition"
                >
                  <Sparkles className="w-4 h-4 text-blue-600" />
                  <span>Score Against Jobs</span>
                  <ArrowRight className="w-4 h-4 text-blue-600" />
                </Link>
              </div>
            </div>
          </div>
        </div>
      );
    };

  if (isLoadingProfile) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="bg-white rounded-2xl p-6 sm:p-8 shadow-sm border border-slate-200">
          <div className="h-6 w-48 bg-slate-200 rounded mb-4" />
          <div className="h-4 w-96 max-w-full bg-slate-100 rounded mb-6" />
          <div className="h-44 bg-slate-50 border-2 border-dashed border-slate-200 rounded-2xl flex items-center justify-center">
            <div className="h-8 w-40 bg-slate-200 rounded-lg" />
          </div>
        </div>
      </div>
    );
  }

  if (reviewOnly || manualEntry) return <div className="space-y-4">
    {isParsing && <p role="status">Reading your resume...</p>}
    {parseError && <p role="alert" className="text-sm text-amber-800">{parseError}</p>}
    {!isParsing && profile && renderFactReview()}
  </div>;

  return (
    // Session replay: the fact review renders the parsed resume line by line (name, contact, roles), so the whole
    // component is masked (data-ph-mask); inputs inside stay masked as inputs on top of that.
    <div className="space-y-8" data-ph-mask="">
      {/* If confirmed facts exist, render Fact Review FIRST */}
      {hasConfirmedFacts ? (
        <>
          {profile && renderFactReview()}

          {/* Secondary Collapsible Replace-Upload Dropzone below confirmed resume */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
            <button
              type="button"
              onClick={() => setShowReplaceUpload(!showReplaceUpload)}
              className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition cursor-pointer"
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                  <UploadCloud className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900">Replace or Re-upload Resume File</h4>
                  <p className="text-xs text-slate-500">Upload a newer PDF or DOCX file to re-extract fresh facts</p>
                </div>
              </div>
              <span className="text-xs font-bold text-blue-600 bg-blue-50 px-3 py-1.5 rounded-lg border border-blue-100">
                {showReplaceUpload ? "Collapse Upload Zone" : "Upload New File"}
              </span>
            </button>
            {showReplaceUpload && (
              <div className="p-6 border-t border-slate-200 bg-slate-50/50">
                {renderDropzoneContent()}
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="bg-white rounded-2xl p-6 sm:p-8 shadow-sm border border-slate-200">
            {renderDropzoneContent()}
          </div>
          {profile && renderFactReview()}
        </>
      )}
    </div>
  );
}
