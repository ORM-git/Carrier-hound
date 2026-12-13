# Paid-traffic attribution: how a campaign reaches PostHog

Owner-facing question this answers: **why did 98.7% of sessions carry no `utm_source`, and what now guarantees that a click on an ad is measurable?**

## The failure, measured on production (13 Dec 2026)

Reproduced with a fully marked ad URL on careermonke.com in a browser with no cookie consent:

`/?utm_source=ig&utm_medium=paid&utm_campaign=cmtest_dec13&utm_id=120220000000&utm_content=cmtest_content&utm_term=cmtest_term&fbclid=cmtestfbclid123`

| Step | Result |
| --- | --- |
| Landing page, no consent | no PostHog init (correct), no campaign record kept anywhere |
| Click a CTA (`<a href="/signup">`, a full page load) | the campaign parameters are gone from the URL |
| Accept cookies on `/signup` | PostHog initializes and records `$referrer: "$direct"`, **no `utm_source`, no `utm_campaign`, no `fbclid`** |

The cause is timing, not the ad links:

1. Every landing-page CTA is a plain `<a>`, so each click is a full page load and the query string does not follow.
2. posthog-js reads campaign parameters from `location.href` **at init only** (`update_campaign_params`), and init here waits for window load, idle time **and** cookie consent.
3. The app's own capture (`src/lib/analytics/utm.ts`) ran from the consent-gated pageview tracker, so it read the same post-navigation URL. It stored nothing when the visitor consented on any page other than the landing page.
4. The captured record was never attached to any analytics event anyway: `buildEarlyAccessPayload` has no callers.

So the only visitors whose campaign reached PostHog were those who accepted cookies **while still on the landing page**. Everyone else - the normal first-visit path, land then click then accept - arrived in PostHog as `$direct`.

Two things this is *not*: it is not a missing-UTM problem on the ad links (the marked URL arrived intact), and it is not a navigation problem (see below).

## What survives today

With consent already stored at landing, posthog-js registers the campaign as session properties and they persist across full page loads and the OAuth round trip. Verified live: landing on the marked URL, then loading `/about` in the same tab, left `utm_source`, `utm_campaign` and `fbclid` on the session. That is the mechanism the fix leans on - it just has to be fed the campaign even when the URL no longer has it.

## The fix

- `src/lib/analytics/utm.ts` captures the campaign **once per tab, at the first client tick**, from the URL the visitor actually arrived on, and keeps it in `sessionStorage` under `cm_attribution` (first touch wins). It now covers `utm_id` and the ad-platform click ids `fbclid`, `gclid`, `msclkid`, `ttclid`, `igshid` as well as the five `utm_*` fields.
- `src/components/analytics/AttributionBoot.tsx` (mounted in the root layout) runs that capture at module evaluation, before hydration and before any consent gate. Without it, a click on a plain `<a>` CTA can beat hydration.
- `src/lib/analytics/posthog.ts` registers the stored campaign as **super properties** the moment the client initializes - before queued events and any pending identify are flushed - so every event of the session carries it: `$pageview`, `signup_completed`, `login`, `onboarding_completed`, `upgrade_clicked`, `payment_started`, `job_viewed`, `job_apply_clicked`.
- `phIdentify` pins the same set as `$set_once` **person** properties, so first-touch attribution sticks to the person after the tab's session ends. That is what makes revenue attributable: `payment_completed` is sent server-side by distinct id and carries no browser properties.
- The manual `$pageview` in `PostHogProvider` also carries the campaign explicitly, so campaign reports can filter on the pageview even when it fires before registration lands.

### Consent

The capture itself runs before consent, and that is deliberate: it stores the campaign that was already in the URL the visitor asked for, holds no identifier (no user id, no cookie, no device or person data), is session-scoped, and dies with the tab. Nothing is sent anywhere before consent - the facade still refuses to initialize or capture, and every payload builder checks consent first. The record is the same audited key as before (`cm_attribution`, `sessionStorage`), documented in `docs/client-state-audit.md`.

## What to check after this ships

### 1. The deterministic path (either it works or it does not)

In a private window: land on a marked URL, click a CTA through to `/signup`, accept cookies there. That `/signup` `$pageview` must carry `utm_source`, `utm_campaign` and `fbclid`. Then sign up and open the person: the same values are set once on the person, so `signup_completed`, `onboarding_completed` and any later `payment_completed` resolve to the same campaign.

### 2. The number, within a day of the deploy

Before the fix, over 30 days: 1,868 of 1,893 sessions carried no `utm_source` (1.3% did, 13 sessions with `utm_source=ig`), while **47 sessions carried `fbclid`**. A Meta ad click carries both, so the gap between those two counts is the traffic whose campaign was being thrown away.

HogQL over the PostHog project (written against the standard property shape; it has not been run against the project from this branch):

```sql
SELECT toDate(timestamp) AS day,
       count(DISTINCT properties.$session_id) AS sessions,
       count(DISTINCT if(properties.utm_source IS NOT NULL, properties.$session_id, NULL)) AS with_utm_source,
       count(DISTINCT if(properties.fbclid IS NOT NULL, properties.$session_id, NULL)) AS with_fbclid
FROM events
WHERE event = '$pageview'
  AND timestamp >= now() - INTERVAL 14 DAY
GROUP BY day
ORDER BY day DESC
```

**What the numbers should do.** `with_utm_source` should climb toward `with_fbclid` within a day or two of the deploy and then stay within a few sessions of it, because the two arrive together on an ad click. The target is **utm_source ≈ fbclid**, not "most sessions have a utm_source": organic and direct traffic has none and should not, so a number near 100% would mean something is inventing a campaign.

**If it does not move**, the payload is not being built: confirm the deployed bundle contains `AttributionBoot`, and that `sessionStorage.cm_attribution` exists after a marked landing.
