"use client";
import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import LoggedInAppShell from "@/components/shell/LoggedInAppShell";
// The same exit the resume page takes, from one file: a Free reader who types this URL gets manual resume entry, which
// produces a resume, which produces a score - the same benefit the lock withholds, one route over (main, 29 Dec 2026).
import RedirectToPricing from "@/components/billing/RedirectToPricing";
import ResumeUploadAndConfirm from "@/components/resume/ResumeUploadAndConfirm";
import { getAuthUser } from "@/lib/auth/session";
import { getProAccessStatus } from "@/lib/billing/subscription";
import type { User } from "@supabase/supabase-js";
// The cookie notice is fixed over the bottom of the screen and covered "Confirm & save", the last control here. The page
// ends above it, by its measured height, and a button that takes focus stops above it too. 0px once it is accepted.
export default function ManualResumePage() {
 const router=useRouter(); const [user,setUser]=useState<User|null>(null); const [access,setAccess]=useState<{isPro:boolean,isDefinitive:boolean}|null>(null); const [error,setError]=useState(false); const [authResolved,setAuthResolved]=useState(false);
 useEffect(()=>{let stopped=false;void getAuthUser().then(async current=>{if(!stopped)setAuthResolved(true);if(!current){router.replace("/login?returnTo=/resume/manual");return;}const result=await getProAccessStatus(current.id);if(!stopped){setUser(current);setAccess({isPro:result.isPro,isDefinitive:Boolean(result.isDefinitive)});}}).catch(()=>{if(!stopped){setAuthResolved(true);setError(true);}});return()=>{stopped=true;};},[router]);
 return <LoggedInAppShell pageLabel="RESUME" user={user} authResolved={authResolved} isPro={Boolean(access?.isPro)}><main className="w-full max-w-4xl mx-auto px-4 py-5 pb-[calc(1.25rem+var(--cm-cookie-notice-height,0px))] [&_button]:scroll-mb-[var(--cm-cookie-notice-height,0px)] space-y-4"><Link href="/resume" className="inline-flex min-h-[44px] items-center text-sm text-blue-700">Back to resume</Link><h1 className="text-xl font-bold">Resume details</h1>{error?<p role="alert">Could not check access. Reload to try again.</p>:access&&access.isDefinitive&&!access.isPro?<RedirectToPricing next="/resume/manual" from="resume"/>:!access?<p role="status">Checking access...</p>:<ResumeUploadAndConfirm manualEntry isPro={access.isPro} onProfileConfirmed={()=>router.push("/resume")}/>}</main></LoggedInAppShell>;
}
