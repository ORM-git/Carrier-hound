/**
 * The category an account already told us, when it told us exactly one (29 Dec 2026).
 *
 * The picked category lives in a browser cookie, so a reader who signed up on another device is asked again. The
 * account does carry the same vocabulary: `user_preferences.categories` is derived from roles at onboarding. When it
 * holds EXACTLY ONE valid catalog slug, that is an answer and the reader must not be prompted; a list of three says
 * nothing about which feed they want, and guessing one would be inventing an answer.
 *
 * Nothing here writes. The caller decides what to do with the answer - the gate seeds the cookie with it - and a save
 * that empties `categories` removes the fallback without this module pretending otherwise.
 */
import { resolveCategorySlug } from "@/lib/taxonomy";

/** The one catalog category in the list, or "" when there are none, several, or a value the catalog does not know. */
export function singleAccountCategory(categories: unknown): string {
  if (!Array.isArray(categories)) return "";
  // Resolved to the catalog's own slug, with the same resolver the routes use, so an alias stored by an older write
  // still counts and a value the catalog does not know is not an answer.
  const valid = Array.from(new Set(
    categories
      .filter((c): c is string => typeof c === "string")
      .map((c) => resolveCategorySlug(c.trim()))
      .filter((c): c is string => Boolean(c))
  ));
  return valid.length === 1 ? valid[0] : "";
}

/** Read the account's categories and answer the single one, or "" - the same tri-state rule, from the database. */
export async function readAccountCategory(client: any, userId: string): Promise<string> {
  if (!client || !userId) return "";
  try {
    const { data, error } = await client
      .from("user_preferences")
      .select("categories")
      .eq("user_id", userId)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) {
      // A legacy row without deleted_at: the same fallback the onboarding read uses. A failed read is not an answer.
      const legacy = await client.from("user_preferences").select("categories").eq("user_id", userId).maybeSingle();
      if (legacy.error) return "";
      return singleAccountCategory(legacy.data?.categories);
    }
    return singleAccountCategory(data?.categories);
  } catch {
    return "";
  }
}
