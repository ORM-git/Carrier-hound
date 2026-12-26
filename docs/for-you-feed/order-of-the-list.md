# The order of the For You list, and the four places it can move

Written 26 Dec 2026, after a reading of the live build that looked like a defect and was not one. If you are here
because a higher number sits under a lower one, this page names the reason before you file it again.

## The claim, and where it stops being true

The owner's requirement is that the feed reads **highest score first**. That is true **inside a tier** and **inside
the reader's category**. It is not a single global sort, and four separate rules can put a smaller number above a
bigger one. Each is deliberate.

## The four rules, in the order they run

1. **Tier, then score** - the comparator is inline at `src/app/jobs/page.tsx:3339-3344`, using `recommendedRowTier`
   (imported from `src/lib/matcher/scoring.ts` at `page.tsx:52`). It compares the row's admission tier first, and only
   then the score it prints, then posted date, then id. The reason is the owner's 13 Dec decision, still written at
   `src/lib/matcher/scoring.ts:1445`: a row admitted by relaxing a filter is a broader match, and no score makes it an
   exact one. So a **relaxed 58% row sorts below an exact 54% row** and that is the rule working, not failing.
   `compareByRecommendedRanking` still exists at `scoring.ts:1438` and the feed **no longer calls it** (#3723, 26 Dec) -
   its name appears only in a comment at `page.tsx:3329`. Do not follow that name looking for this order.
2. **Exact category first** - `orderByExactCategory`, `src/app/jobs/page.tsx:3359` (owner, 14 Dec): "a 58% row from
   another category never outranks a 32% row from the one they asked for".
3. **Open rows first** - `openRowsFirst`, `src/app/jobs/page.tsx:3364` (owner, 19 Dec): the open five are the first
   five the reader SEES, so a masked row never sits above an open one.
4. **The handover to the tail** - `src/app/api/jobs/recommended/route.ts:3895-3901`. When the ranked walk is
   exhausted, the feed continues with older inventory in **recency** order and says so on the wire:
   `order: "recency"`, `orderReason: "tail"`. This is "the list never ends at the last match", not a broken cursor.
   A tail row's score can be anything, so a tail page legitimately opens with a higher number than the ranked page
   before it closed with.

## The reading this page was written from

Live build `4534e64a`, signed in, filters `category=engineering&level=senior&jobType=full-time&country_code=IN`:

- page 1: `order: "ranked"`, 25 rows, scores `77,71,66,66,66,66,66,65,65,63,63,61,60,60,60,60,59,58,57,54,54,54,54,54,54`
  - no inversion on the page itself;
- page 2 with that cursor: `order: "recency"`, `orderReason: "tail"`, head `66,60,60,60,...`;
- the rendered list therefore showed **one** inversion, where the ranked page's `54` was followed by a tail row at
  `58`. Every score after it descended.

On that page every row was `category: "engineering"` and `comp_masked: false`, so rules 2 and 3 moved nothing there:
the inversion is rule 4, the handover.

## What is not on the wire

**The tier is not in the payload.** The response carries `matchScore`, `scoreBasis` and `scoreRevision`, and no
admission tier. So "exact above relaxed" cannot be read from an API response or from the DOM - only the server knows
which rows were admitted by relaxing a filter. Do not add a field to prove it; if a probe is ever needed, it belongs
in a row of its own with that cost stated.
