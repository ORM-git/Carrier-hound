import { readRuntimeEnv } from "@/lib/env/runtimeEnv";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

/**
 * Server-side Supabase client.
 * Use this in Server Components, Route Handlers, and middleware.
 * Reads the session from HTTP cookies so auth state is always current.
 * NEVER import this in "use client" components.
 * Throws when the public Supabase env vars are missing. No placeholder fallbacks.
 */
export async function createClient() {
  const cookieStore = await cookies();
  const supabaseUrl = readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL");
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      "Missing Supabase environment variables: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be set."
    );
  }

  return createServerClient(
    supabaseUrl,
    supabaseAnonKey,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // setAll is called from Server Components where cookies are read-only.
            // Middleware handles the actual cookie writes.
          }
        },
      },
    }
  );
}

/**
 * Server-side Supabase client with the service-role key.
 * Bypasses RLS - use ONLY in trusted server-side admin scripts and workers.
 * Never expose to the browser.
 * Throws when SUPABASE_SERVICE_ROLE_KEY is missing. Never falls back to the anon key.
 */
export async function createAdminClient() {
  const cookieStore = await cookies();
  const supabaseUrl = readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL");
  const supabaseKey = readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      "Missing Supabase environment variables: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set for admin access."
    );
  }

  return createServerClient(
    supabaseUrl,
    supabaseKey,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Server Component - middleware handles writes
          }
        },
      },
    }
  );
}
