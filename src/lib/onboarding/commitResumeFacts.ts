import { createClient } from "@/lib/supabase/client";

/** Asks the server to bring the profile up to date with the resume read in setup. True when it answered yes. */
export async function commitParsedResumeFacts(): Promise<boolean> {
  const { data: { session } } = await createClient().auth.getSession();
  if (!session?.access_token) return false;
  const res = await fetch("/api/onboarding/resume", {
    method: "PATCH",
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  return res.ok;
}
