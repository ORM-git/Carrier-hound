# Production env names on the Pages project

Names and binding types only. No values, ever: this file exists so the next person can answer "is it set, and is it a
secret" without hunting through the dashboard, and a list of names is not sensitive.

Source: the Pages project `carrier-hound`, `deployment_configs.production.env_vars`, read on 1 Jan 2027. Sixty-one
entries.

Two things this list cannot tell you, both learned the hard way:

- **A secret's value is never returned by the API.** `secret_text` means the value is not in the response at all, so a
  blanked secret and a healthy one look identical here. Two blanking incidents on 30 Dec went unnoticed for that reason.
- **A secret is not in `process.env` at runtime.** Only variables declared in the build environment are, so server code
  must read the request's runtime env (`getRuntimeEnv`, or the Cloudflare context symbols). `/api/ticker` read
  `SUPABASE_SERVICE_ROLE_KEY` from `process.env` and reported it missing 111 times while answering 200.

| Name | Binding |
| --- | --- |
| APPS_SCRIPT_MAIL_SECRET | secret_text |
| APPS_SCRIPT_MAIL_URL | secret_text |
| CM_COUNTRY_EQUALITY_ONLY | plain_text |
| CM_EXCLUDED_SKILLS_RPC | plain_text |
| CM_INDUSTRY_FILTER_RPC | plain_text |
| CM_PREFERRED_SKILLS_RANKING | plain_text |
| COMPANY_GROUP_ID_SECRET | secret_text |
| CRON_SECRET | secret_text |
| EARLY_ACCESS_NOTIFY_EMAIL | secret_text |
| FAST_MODEL | plain_text |
| GMAIL_CLIENT_ID | secret_text |
| GMAIL_CLIENT_SECRET | secret_text |
| GMAIL_REFRESH_TOKEN | secret_text |
| GMAIL_SENDER_EMAIL | secret_text |
| GMAIL_SENDER_NAME | secret_text |
| JOB_FUNCTION_FILTER_V2_ENABLED | plain_text |
| JOB_FUNCTION_PILL_FILTER_ENABLED | plain_text |
| JOB_FUNCTION_TAXONOMY_STATIC | plain_text |
| LOCK_LOCATION_SALARY_ENABLED | plain_text |
| NEXT_PUBLIC_AUTORENEW_ENABLED | plain_text |
| NEXT_PUBLIC_BILLING_ENABLED | plain_text |
| NEXT_PUBLIC_CM_GLOBE_DESIGN | plain_text |
| NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS | plain_text |
| NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED | plain_text |
| NEXT_PUBLIC_PANEL_SERVER_SCORE_ENABLED | plain_text |
| NEXT_PUBLIC_POSTHOG_HOST | plain_text |
| NEXT_PUBLIC_POSTHOG_KEY | plain_text |
| NEXT_PUBLIC_RAZORPAY_KEY_ID | plain_text |
| NEXT_PUBLIC_SENTRY_DSN | plain_text |
| NEXT_PUBLIC_SITE_URL | plain_text |
| NEXT_PUBLIC_STATIC_LOGO_FALLBACK | plain_text |
| NEXT_PUBLIC_SUPABASE_ANON_KEY | plain_text |
| NEXT_PUBLIC_SUPABASE_URL | plain_text |
| PREFERENCE_EXCLUSIONS_ENABLED | plain_text |
| RANKING_POOL_VERSION | plain_text |
| RAZORPAY_AUTORENEW_PLAN_MONTHLY | plain_text |
| RAZORPAY_AUTORENEW_PLAN_QUARTERLY | plain_text |
| RAZORPAY_AUTORENEW_PLAN_WEEKLY | plain_text |
| RAZORPAY_KEY_ID | plain_text |
| RAZORPAY_KEY_SECRET | secret_text |
| RAZORPAY_MODE | plain_text |
| RAZORPAY_WEBHOOK_SECRET | secret_text |
| RECOMMENDED_GUEST_SHARED_CACHE_ENABLED | plain_text |
| RESEND_API_KEY | secret_text |
| SALARY_MIN_NORMALIZED_ENABLED | plain_text |
| SEARCH_CACHE_BEFORE_LIMITER_ENABLED | plain_text |
| SEARCH_DEADLINE_FORCE_DEBUG | plain_text |
| SEARCH_ESTIMATED_COUNT_ENABLED | plain_text |
| SEARCH_ID_FIRST_PAGE_ENABLED | plain_text |
| SEARCH_SKIP_VERIFIED_FIRST_ENABLED | plain_text |
| SENTRY_DSN | plain_text |
| SHARED_RANKING_CACHE_ENABLED | plain_text |
| SHARED_RESPONSE_CACHE_ENABLED | plain_text |
| SMART_MODEL | plain_text |
| STATS_SHARED_CACHE_ENABLED | plain_text |
| SUPABASE_SERVICE_ROLE_KEY | secret_text |
| TIER_CONTINUATION_ENABLED | plain_text |
| UNSUBSCRIBE_SECRET | secret_text |
| UPSTASH_REDIS_REST_TOKEN | secret_text |
| UPSTASH_REDIS_REST_URL | plain_text |
| WORK_AUTH_REQUIREMENTS_ENABLED | plain_text |

Never write this map through the API to change one value. The PATCH is whole-map and secrets read back empty, which is
how sixteen of them were blanked twice on 30 Dec. A missing or blank value goes to the owner for the dashboard.
