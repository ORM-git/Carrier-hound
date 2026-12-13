# Resume required at onboarding, and the resume's years reach the score

Owner, 11 Dec 2026: "Resume ko mandatory kardo then resume parsing karo .. and score ka logic batao to .."

Two changes, one purpose: the resume stops being optional and stops being stored-and-ignored.

## 1. The gate

`src/lib/onboarding/resumeGate.ts` holds the rule; `OnboardingStep2` applies it.

- **Where it gates:** the Step 2 finish control (`btn-onboarding-finish`, `btn-onboarding-finish-mobile`). It is disabled, labelled `Upload a resume to continue`, with `RESUME_REQUIRED_HINT` above it, until a resume upload is saved (`resumeName`). The per-card resume `Skip` control is gone. LinkedIn keeps its skip: it is still optional.
- **What "saved" means:** the same state the card shows as "Resume saved", i.e. `/api/onboarding/resume` returned success and the upload pointer row exists. A file whose text we could not read still satisfies the gate. The alternative is refusing a signup over a scanned PDF. The parse status line says plainly that we could not read it and that matches fall back to preferences, instead of the old "you can continue" wording.
- **Flag:** the gate exists only while `NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED` is on. With Step 2 off there is no upload control at all, so requiring one would deadlock onboarding. The flag is on in production: `POST /api/onboarding/resume` answers 401 (missing auth) rather than 503 `FEATURE_COMING_SOON`.
- **Not a security boundary.** This is a flow gate, like the existing `VIEW_JOBS_AUTH_HREF` signup gate. `/jobs` is a public route with a guest feed; a signed-in user can still reach that feed by URL, and a direct `POST /api/onboarding` is not blocked. Accounts that completed onboarding before this change keep their access and are not bounced to an upload wall.
- **Path length is unchanged:** landing → View Jobs (`/signup?next=/jobs`) → Step 1 → Step 2 → `/jobs`. Same screens as before; Step 2 just cannot be passed empty.

## 2. The resume's years now reach the score

`experienceLevelFromResumeYears` in `src/lib/jobs/recommendations.ts`:

| parsed years | level |
|---|---|
| < 1 | entry |
| 1 to < 6 | mid |
| >= 6 | senior |

Bands are `RESUME_EXPERIENCE_BANDS`. Lead and director are never inferred from years alone.

Why this is the wiring that was missing: onboarding Step 1 never asks for an experience level, so a new account has none, the experience term (0-20 of the 100 base points) scored 0 for every job, and the mid-seeker seniority factor never applied. The parsed resume already measured total years; nothing read it. `prepareAnswers` now uses it when, and only when, the account stated no level. A stated level always wins.

An inferred level feeds the experience points but **never the seniority hard filters** (`experienceInferred`). Those filters encode an explicit user statement ("I am senior, do not show me junior roles"), and a mis-read years count must not silently remove jobs from the feed. This is also why the mid seniority factor (which zeroes VP/director titles) is skipped for inferred levels.

Still unused by the score: `education` and `location` from the parsed profile. Skills, titles and preferred roles already fed the existing bounded resume term (0-15 points).

## 3. Verification (11 Dec 2026)

- `npx vitest run src/lib/jobs src/lib/matcher src/app/api/jobs src/app/api/onboarding src/components/onboarding` - green (about 2,100 tests).
- `npx tsc --noEmit` and eslint on the changed files - clean.
- Before/after with the production parser on a real LinkedIn "Save to PDF" resume fixture (8.5 years, 4 skills) and 50 live job rows from `https://careermonke.com/api/jobs/recommended?q=data%20analyst`: 24 of 50 rows changed, average +19.1 raw points, and the top 10 reshuffled (three senior-titled analyst roles entered, three plain ones left). The same resume cut to 3 years (mid) changed 24 of 50 with an average +20.2.
- Screenshots of Step 2 at 390px and 1280px with the gate active: hint, `Required` badge, disabled finish control, no resume skip.
