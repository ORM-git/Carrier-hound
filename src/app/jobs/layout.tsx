import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { evaluatePaidGate } from "@/lib/auth/paidOnboardingGate";
import { evaluateResumeGate } from "@/lib/auth/resumeGate";

export const runtime = "edge";

// Middleware can skip its checks on a stale completion cookie or deadline.
// Verify the current account before returning the client feed in either case.
export default async function JobsLayout({ children }: { children: React.ReactNode }) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/login?next=%2Fjobs");

  const admin = getSupabaseAdminClient();
  const plan = await evaluatePaidGate(admin, user.id);
  if (plan === "unpaid") return children;
  if (plan !== "paid") throw new Error("Could not verify your plan. Please retry.");

  const { data, error } = await admin.from("user_preferences")
    .select("roles, onboarding_completed")
    .eq("user_id", user.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error("Could not verify your preferences. Please retry.");
  if (data?.onboarding_completed !== true || !Array.isArray(data.roles) ||
      !data.roles.some((role: unknown) => typeof role === "string" && role.trim())) {
    redirect("/onboarding?paidSetup=1&next=%2Fjobs");
  }

  const resume = await evaluateResumeGate(admin, user.id);
  if (resume === "missing") redirect("/onboarding?paidSetup=1&step=2&next=%2Fjobs");
  if (resume !== "present") throw new Error("Could not verify your resume. Please retry.");
  return children;
}
