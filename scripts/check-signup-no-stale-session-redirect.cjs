#!/usr/bin/env node
/**
 * Guards /signup against trusting a stale local session.
 *
 * Live build b7a64ab54a89: signup called getAuthUser(), whose fast path is
 * supabase.auth.getSession(). An expired sb-* auth cookie still produced a
 * locally readable session, so a signed-out visitor was redirected off
 * /signup to /jobs about three seconds after the form rendered. /login hit
 * the same bug and was fixed with getValidatedAuthUser(); signup was not.
 */
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "src", "app", "signup", "page.tsx");
const src = fs.readFileSync(FILE, "utf8");

function fail(msg) {
  console.error("FAIL: " + msg);
  process.exit(1);
}

if (/\bgetAuthUser\b/.test(src)) {
  fail(
    "src/app/signup/page.tsx must not use getAuthUser(): its getSession() fast path " +
      "treats a stale local session as signed in and redirects signed-out visitors off /signup"
  );
}

if (!/getValidatedAuthUser\(\)\s*\.then/.test(src)) {
  fail("the signup auto-redirect must await getValidatedAuthUser()");
}

console.log("ok: /signup redirects only on a server-validated session");
