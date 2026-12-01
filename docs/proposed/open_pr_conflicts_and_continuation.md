# Open-PR conflict report and the #734 vs #995 continuation decision (proposed)

Report only. No other PR was edited, rebased, pushed to or commented on.

**Method:** main `48016cc2`. Each PR head was merged locally (`git merge --no-commit --no-ff`) in a scratch worktree
created this session, the conflicted files were recorded, and the merge was aborted. Nothing was committed or pushed.
Route conflict hunks were read by hand.

**Definitions:**
- **Textual:** the sides touch adjacent or identical lines, but resolving to main's side loses nothing the PR meant.
- **Semantic:** both sides change the same behavior, so a resolution must pick one behavior.
- **Merged contracts:** #995 tier continuation (`TIER_CONTINUATION_ENABLED`), #1000 shared cache (`SHARED_RANKING_CACHE_ENABLED` +
  `RANKING_POOL_VERSION`), #1001 snapshot policy validator. All flags are off.

Correction to #1011's first report: **17** open PRs conflict with main, not 15.

## 1. Conflict table (17 PRs)

| PR | Head | Conflicted files | route.ts hunks (lines on #995/#1000 wiring) | Kind | Merged flag-off contracts affected |
|---|---|---|---|---|---|
| #734 infinite recommended feed | 65b3a93e | 3: recommended route, `jobs/page.tsx`, pagination test | 2 (33) | **Semantic**: replaces bounded-pool `page` paging with DB-offset `nextCursor` chunks beyond the pool; hunk 2 is the #1000 cache block | **#995** (second continuation model; see section 2), **#1000** (a `cursor` param would enter the cache filter signature, giving one key per chunk), row 49 (shows an end-of-list message) |
| #798 snapshot feed prototype | bd9a3aa3 | 2: route, route.test | 4 (7) | **Semantic**: moves the route body into `resolveRecommendedRequest`/`applyRecommendedFilters`/`formatRecommendedJobs`; its version has no tier or cache code | **#995, #1000**: wiring must be ported into the extracted helpers |
| #810 #798×#796 salary integration | 795d9a72 | 8: route, search route, service, cache-posture doc/script, postgrestLogicTree, sourcePolicyCoverage, route.test | 4 (7) | **Semantic** (same refactor as #798, plus the browse-filter salary path) | **#995, #1000**; also `postgrestLogicTree.ts`, which the #1006/#1009 harnesses import |
| #813 #810 review fixes | 8c3609b5 | 8 (same as #810) | 4 (7) | **Semantic** (as #810) | **#995, #1000**; harness helper as #810 |
| #799 ranked-snapshot prototype | 04762a46 | 2: route, cache-posture script | 3 (3) | **Semantic**: replaces the row formatter with `formatRecommendedRow`, which emits no `tierProvenance` | **#995** (provenance field dropped); #1000 import hunk is textual |
| #715 mobile fixes | f40773e7 | 47 (UI, shell, pricing, auth, scoring, pagination, both job routes) | 3 (2) | **Textual on wiring / semantic on scores**: a stale base reverts `matchScore` to the pre-28 Nov rule and drops `scoredAt` | **#995** if resolved PR-side (the `tierProvenance` spread is inside the hunk); #1000 import hunk textual |
| #698 company logo contract | eccce671 | 30 (logo pipeline, workflow, scraper, routes) | 2 (2) | **Textual on wiring / semantic on scores** (same stale score lines as #715); logo change itself textual | **#995** if resolved PR-side (`tierProvenance` in hunk) |
| #850 netlify masking | f9ebd6a9 | 8 | 1 (0) | **Semantic**: score Pro-only (owner 24 Nov) vs main's signed-in Free score (owner 28 Nov, later) | None of #995/#1000/#1001; superseded by a later owner decision |
| #847 paid-only score | 2e452e79 | 5 | 1 (0) | **Semantic** (as #850) | None; superseded |
| #846 gating sentinel (on #847's branch) | 182822d5 | 9 | 1 (0) | **Semantic** (as #850) | None; superseded |
| #729 compact free salary | e746dc5a | 9 | 3 (0) | **Textual**: renames `isSignedIn`→`signedIn`; same salary policy (signed-in see salary, visitors masked) | **#1000** if resolved PR-side: the cache gate reads `signedInUserId`, which the PR side drops |
| #770 preferences sheet | a0ff1152 | 17 | 2 (0) | **Textual**: feed constraints are already on main; the PR's copy duplicates merged code | None |
| #748 dedupe request reads | 45c7090a | 1: route | 1 (0) | **Textual**: import line (`createSavedProfileReads`) | None |
| #816 preferences v5 | fdaa6025 | 13 (UI, search route, service, fixtures) | 0 (route merges clean) | Outside wired paths; not assessed beyond file list | None textually |
| #806 location dedupe | 910eac6f | 15 (UI, evidence logs, search route, service) | 0 | Outside wired paths | None textually |
| #805 prefs arrival repair | f386cbf9 | 12 (UI, evidence logs, search route, service) | 0 | Outside wired paths | None textually |
| #796 video filters | 8fe8120b | 2: search route, service | 0 | Outside wired paths | None textually |

**#1001 (validator)** is untouched by all 17. None of them import `rankedSnapshotLifecycle`.

**Not run:** none of the 17 can run its tests until someone resolves its conflicts, which is the owner's or the PR owner's call. The 7 PRs that
merge cleanly were run on Actions (#1011, `verify-open-prs`).

## 2. Owner decision: #734 vs #995 for feed continuation

### The conflict
Both PRs answer the same question: what does Recommended show after the first bounded pool (1000 rows) runs out?
- **#995 (merged, `TIER_CONTINUATION_ENABLED` off):** follows the owner policy of 1 Dec, rows 49/50 (`owner-2026-12-01-row49-row50`).
  - When the strict pool is exhausted, it **widens**: tier 1 drops the saved country, tier 2 also drops the role.
  - It shows widened jobs with `tierProvenance`, no end-of-results message, the scorer untouched, and tier 0 byte-identical.
- **#734 (open, 24 Nov, 187 commits behind main):** makes the strict pool **deeper**.
  - After the 1000-row pool it hands out DB-offset `nextCursor` chunks of the *same strict query*, ranked per chunk.
  - It shows "the end-of-list message … only when the corpus is genuinely exhausted".

They collide on three points:
1. **Paging model:** #734 replaces `page`-within-pool with a server cursor. #995 continues by tier inside one response. Two
   cursors, one for chunk offset and one for tier/offset (#990's `ContinuationCursor`), would compete for the same `hasNextPage`.
2. **Row 49:** #734 ends with an end-of-list message. The owner settled row 49 on 1 Dec, after #734: no end message.
3. **#1000 cache:** the cache key's filter signature excludes only `page`/`pageSize`. A `cursor` parameter would make one
   cache key per chunk. That is safe but wasteful, and needs a deliberate choice.

### Options
| Option | What it means | Fits rows 49/50? | Cost / risk |
|---|---|---|---|
| **A. #995 owns continuation; #734 superseded** | Keep tiers as the only continuation model. #734's welcome-banner total fix (`min(total, 30)`) can be redone on its own as a UI-only change | Yes | Lowest. Large domains still stop at 1000 strict rows before widening, so a user may see widened jobs while more strict matches exist past the pool |
| **B. Compose: deeper strict pool, then tiers** | Strict continues in #734-style chunks until the strict corpus is exhausted, then tier 1, then tier 2. One cursor `{tier, offset}` (already in #990's contract). The end message is removed | Yes, once the end message is removed | Highest. Rebase plus redesign of #734 on top of #995/#1000, cache key rules for cursors, new matrix and edge fixtures. Needs owner approval as a new change |
| **C. #734 owns continuation; tiers stay off** | Deep strict-only paging with an end message | **No**: reopens row 49 (end message, no widening) | Contradicts a settled owner decision |

### Recommendation
**Option A now**, with B as an optional, evidence-gated follow-up.
- A needs no code: #995 is merged and flag-off, and #1009/#1011 prove its flip path.
- Whether B is worth building depends on a fact nobody has measured: how many signed-in users have more than 1000 strict matches.
  That is an owner-run production count. Agents run no SQL. If the number is material, approve B as a new, flag-gated change.

**For the owner to decide:** A, B or C, and whether #734 should be closed as superseded (A), or kept and reworked (B).

## 3. Refresh against main `19587961` (1 Dec evening; #1006 merged)

I recomputed the section 1 table the same way: a fresh scratch worktree created this session, a real `git merge --no-commit --no-ff` of each
PR head, then abort. Nothing was committed or pushed.

**Result: no change.**
- **Still open, same heads, same conflicts:** all 17 PRs in section 1. Conflicted-file counts, route.ts hunks and wiring lines are
  identical: #734 2/33, #798/#810/#813 4/7, #799 3/3, #715 3/2, #698 2/2, the other six route conflicts with 0 wiring lines,
  and #816/#806/#805/#796 with route.ts clean.
- **Resolved by merging:** none of the 17.
- **New conflicts from merged work:** none. #1006's squash (`19587961`) adds only its 4 files (flag-matrix test, fixtures, golden, doc).
  No open PR other than #1011 touches them, and none of the 17 conflicts on them.
- **Wired PRs that merge cleanly:** #1001, #978, #957 and #983 still merge cleanly onto `19587961`. #1001 and #978 remain no-ops: their
  content is already on main.
- **New PRs on the wired paths since the first table:** none.

## 4. Queue awareness (Agent B's PRs vs the merge queue)

**Merge queue (1 Dec evening):** #991, #999, #1005, #1007, then the scraper wiring stack #1012–#1019. None touches
`src/app/api/jobs/recommended/`, `src/lib/checklist/` or any file in #1009, #1011 or #1015, so the queue can land in any order
without conflicting with this lane. Re-check before the next session only if a queue PR is re-scoped.

| PR | Base → head | Merge order | Still needs |
|---|---|---|---|
| #1009 edge fixtures + flip rehearsal | `main` → test/edge-cases-flip-rehearsal | First: it depends only on main (#1006 is merged) | Green CI on the current head (see PR body); QA rebind to the new head; owner read of the rehearsal tables before any flag flip |
| #1011 soak, verification, conflict report, ledger, this note | #1009's branch → test/edge-soak-verification | After #1009 (GitHub retargets it to main when #1009 merges) | Green CI; owner read of sections 1–4 and of the #734 decision (section 2); adds workflow `edge-soak.yml` (pull_request, `test/edge-*` heads only), which the owner should consciously accept |
| #1015 #983 check fix | `feat/multi-retriever-union` (#983) → fix/983-negative-control-scope | Into #983 before #983 merges, or dropped if #983 is closed | The publisher's decision whether #983 takes it. **Not rebased onto main**: on main alone it would have to carry #983's commit, duplicating another PR. It is proven against current main via #1011's `verify-open-prs` leg 1015 |

**Not mine, but blocking in this lane:**
- #734 needs an owner decision (section 2).
- #1001 and #978 are still open with content already on main; the publisher can close or merge them as no-ops.
- #983 fails against main until #1015 or an equivalent fix lands.

## 5. Refresh against main `372bea9f` (1 Dec late evening; #991, #999 and #1012 landed since section 3)

I recomputed the section 1 table with `git merge-tree --write-tree` (a real three-way merge, read-only: no worktree change, no commit, no push).
All heads were re-fetched first.

| Group | PRs (head) | Conflicted files | route.ts hunks / wiring lines | vs section 1 |
|---|---|---|---|---|
| Semantic on #995/#1000 wiring | #734 (65b3a93e) | 3 | 2 / 33 | unchanged |
| | #798 (bd9a3aa3), #810 (795d9a72), #813 (8c3609b5) | 2, 8, 8 | 4 / 7 each | unchanged |
| | #799 (04762a46) | 2 | 3 / 3 | unchanged |
| Textual on wiring, semantic on scores | #715 (f40773e7), #698 (eccce671) | 47, 30 | 3 / 2, 2 / 2 | unchanged |
| Semantic, off the wiring (superseded score rule) | #850 (f9ebd6a9), #847 (2e452e79), #846 (182822d5) | 8, 5, 9 | 1 / 0 each | unchanged |
| Textual, off the wiring | #729 (e746dc5a), #770 (a0ff1152), #748 (45c7090a) | 9, 17, 1 | 3 / 0, 2 / 0, 1 / 0 | unchanged |
| route.ts clean, conflicts elsewhere | #816 (fdaa6025), #806 (910eac6f), #805 (f386cbf9), #796 (8fe8120b) | 13, 15, 12, 2 | 0 / 0 | unchanged |
| Merge cleanly | #1001, #978, #957, #983 | 0 | – | unchanged |

**Summary:**
- **Resolved by merging:** none of the 17; all are still open at the same heads.
- **New conflicts from merged work:** none. #991, #999 and #1012 are scraper-only and changed no conflict set.
- **Flag-contract impact** (#995/#1000/#1001): the same as section 1.
- **New PRs on the wired paths:** only #1024 (this lane's runbook: docs, scripts and one test, no route change).
