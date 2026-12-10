/**
 * src/lib/pagination/cursor.ts
 *
 * Keyset (Cursor-Based) Pagination Utilities.
 *
 * Encodes and decodes opaque, URL-safe cursors composed of [posted_at, id].
 * Provides strict determinism on 100k+ row tables without OFFSET degradation.
 */

export interface KeysetCursorPayload {
  posted_at: string | null;
  id: string;
  /**
   * Leading sort key for the "match" ordering (verified desc, posted_at desc, id desc). `undefined` means a legacy
   * 2-part cursor (no verified key); `null` is a row whose verified is NULL.
   */
  verified?: boolean | null;
  /**
   * Date order for the whole walk. Page 1 of a filtered search is served from a bounded recent window in date order
   * (src/lib/jobs/pageOneWindow.ts); the cursor carries that so the pages after it do not switch back to verified-first
   * ordering over a date-ordered page 1, which would repeat and skip rows. Absent on every other cursor.
   */
  dateOrder?: boolean;
}

export interface KeysetPageResult<T> {
  jobs: T[];
  totalCount: number;
  nextCursor?: string | null;
  hasNextPage: boolean;
}

// Strict UUID regex: standard 8-4-4-4-12 hexadecimal UUID format
export const UUID_REGEX = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// Strict ISO 8601 timestamp regex (requires YYYY-MM-DDTHH:MM:SS with optional subseconds and timezone offset/Z)
export const POSTED_AT_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;

/**
 * Encodes a (posted_at, id) tuple into an opaque URL-safe base64 string.
 * Keeps exact PostgREST posted_at string format to preserve microsecond database precision.
 * Never re-serializes via new Date().toISOString().
 */
export function encodeCursor(postedAt: string | null | undefined, id: string, opts?: { verified?: boolean | null; dateOrder?: boolean }): string {
  let exactPostedAt: string | null = null;
  if (typeof postedAt === "string" && POSTED_AT_REGEX.test(postedAt.trim())) {
    exactPostedAt = postedAt.trim();
  }
  // Only the match ordering carries the leading verified key; other sorts keep the 2-part cursor.
  const verifiedKey = opts && !opts.dateOrder ? (opts.verified === true ? true : opts.verified === false ? false : null) : null;
  const payload = JSON.stringify(
    opts?.dateOrder ? [exactPostedAt, id, verifiedKey, 1] : opts ? [exactPostedAt, id, verifiedKey] : [exactPostedAt, id]
  );

  if (typeof Buffer !== "undefined") {
    return Buffer.from(payload, "utf-8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  // Browser / Edge fallback
  const b64 = btoa(payload);
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Decodes an opaque URL-safe base64 cursor into { posted_at, id }.
 * Enforces strict ISO timestamp and UUID validation; returns null on any malformed or injection payload.
 */
export function decodeCursor(cursorStr?: string | null): KeysetCursorPayload | null {
  if (!cursorStr || typeof cursorStr !== "string" || !cursorStr.trim()) return null;

  try {
    let base64 = cursorStr.trim().replace(/-/g, "+").replace(/_/g, "/");
    while (base64.length % 4 !== 0) {
      base64 += "=";
    }

    let jsonStr = "";
    if (typeof Buffer !== "undefined") {
      jsonStr = Buffer.from(base64, "base64").toString("utf-8");
    } else {
      jsonStr = atob(base64);
    }

    const parsed = JSON.parse(jsonStr);
    if (!Array.isArray(parsed) || parsed.length < 2) {
      return null;
    }

    const [postedAtRaw, idRaw] = parsed;

    // 1. Strict UUID validation on id
    if (typeof idRaw !== "string" || !UUID_REGEX.test(idRaw)) {
      return null;
    }

    // 2. Strict timestamp validation on posted_at (if present)
    let posted_at: string | null = null;
    if (postedAtRaw !== null && postedAtRaw !== undefined) {
      if (typeof postedAtRaw !== "string" || !POSTED_AT_REGEX.test(postedAtRaw)) {
        return null;
      }
      const parsedTime = Date.parse(postedAtRaw);
      if (isNaN(parsedTime)) {
        return null;
      }
      const parsedYear = new Date(parsedTime).getUTCFullYear();
      if (parsedYear < 1970 || parsedYear > 2100) {
        return null;
      }
      posted_at = postedAtRaw;
    }

    // Date-order marker (4th element). A date-ordered cursor has no verified key: ordering is posted_at desc, id desc.
    if (parsed.length >= 4 && parsed[3] === 1) {
      return { posted_at, id: idRaw, dateOrder: true };
    }

    if (parsed.length >= 3) {
      const v = parsed[2];
      if (v !== true && v !== false && v !== null) return null;
      return { posted_at, id: idRaw, verified: v };
    }

    return {
      posted_at,
      id: idRaw,
    };
  } catch {
    return null;
  }
}

/**
 * PostgREST `or=` expression selecting rows strictly AFTER the cursor row.
 * Order (matches the route): [verified desc, NULL verified first] then posted_at desc NULLS LAST, then id desc.
 * With `verified` undefined (legacy cursor, or a sort without the verified key) only (posted_at, id) is compared.
 */
export function keysetAfterFilter(c: KeysetCursorPayload): string {
  const within = c.posted_at
    ? `posted_at.lt.${c.posted_at},and(posted_at.eq.${c.posted_at},id.lt.${c.id}),posted_at.is.null`
    : `and(posted_at.is.null,id.lt.${c.id})`;
  if (c.verified === undefined) return within;
  if (c.verified === null) return `verified.eq.true,verified.eq.false,and(verified.is.null,or(${within}))`;
  if (c.verified === true) return `verified.eq.false,and(verified.eq.true,or(${within}))`;
  return `and(verified.eq.false,or(${within}))`;
}
