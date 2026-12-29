# Preview deployments are not building

**Observed 29 Dec 2026, 08:20Z to 09:57Z, on the `carrier-hound` Cloudflare Pages project.**

## What was seen

**Nineteen preview deployments** were created for branch pushes in that window, and **every one of them is stuck at `queued` with `started_on: null`** - none of the five stages (`queued`, `initialize`, `clone_repo`, `build`, `deploy`) has ever started on any of them. All nineteen are listed below; this is the whole set, not a sample.

| deployment | branch | created | latest stage | started |
|---|---|---|---|---|
| `4e66f270` | `fix-review-gate-cancel` | 08:20:43Z | queued / idle | never |
| `8d14fa6e` | `row-rippling-fallback-visible-v2` | 08:22:21Z | queued / idle | never |
| `1300ad0f` | `dependabot/github_actions/...` | 08:23:56Z | queued / idle | never |
| `dd92c270` | `row-relaxed-filters-v2` | 08:26:52Z | queued / idle | never |
| `2439e6e7` | `fix-topbar-name-jobs` | 08:33:47Z | queued / idle | never |
| `026c6b6b` | `row-category-gate-signin` | 08:35:13Z | queued / idle | never |
| `814dc8cd` | `ci/schema-probe-errors` | 08:38:38Z | queued / idle | never |
| `7896d63f` | `fix-review-gate-cancel` | 08:44:11Z | queued / idle | never |
| `85675b76` | `row-rippling-fallback-visible-v2` | 08:45:40Z | queued / idle | never |
| `c332f580` | `row-evidence-page-cause-v2` | 08:46:22Z | queued / idle | never |
| `0c27f3bd` | `row-category-gate-signin` | 08:47:39Z | queued / idle | never |
| `cc40111b` | `cm/facet-stage-marks` | 08:50:00Z | queued / idle | never |
| `3cd459c2` | `ci/path-gated-matrix` | 09:00:35Z | queued / idle | never |
| `e5c52ac0` | `ci/path-gated-matrix` | 09:01:27Z | queued / idle | never |
| `8c457c70` | `row-category-gate-signin` | 09:10:19Z | queued / idle | never |
| `74014a3c` | `ci/path-gated-matrix` | 09:12:16Z | queued / idle | never |
| `8fabe5be` | `row-country-remote-arm` | 09:26:11Z | queued / idle | never |
| `793a39b6` | `pricing-desktop-three-cards` | 09:30:56Z | queued / idle | never |
| `17aa5640` | `docs/preview-deploys-not-building` | 09:55:56Z | queued / idle | never |
| `ca234f41` | **`main` (production)** | 09:57:05Z | build / **active** | 09:57:11Z |

The last row is the comparison that matters: in the same window, on the same project, with the same `build_config`, a production deployment built and deployed normally - and earlier production deployments in the same period did the same (`fe3b0118` deployed at 09:29:33Z, `2396e925` at 08:51:49Z). So this is not a project-wide build outage and not a bad commit.

## What was ruled out

- **Previews are not disabled.** A preview deployment object is created for every branch push, with `environment: "preview"` and the branch's own `commit_hash`. One of them (`793a39b6`) carries exactly the head of the PR it belongs to.
- **The build configuration is not the difference.** `build_config` (`node scripts/cloudflare-prebuild.mjs && npx @cloudflare/next-on-pages`, destination `.vercel/output/static`) is project-level and applies to both environments; production used it successfully at 09:29Z.
- **Builds are not paused account-wide.** Production built during the window.

## What is not yet known

Why the preview stage never starts. The candidates, in the order worth checking:

1. The project's **preview** deployment configuration - `deployment_configs.preview` carries `env_vars` but no `build_command` or `destination_dir` of its own. Whether that is normal inheritance or a missing setting has not been established.
2. **Build concurrency or build minutes** for the account or project.
3. Whether a **manually created** preview deployment for a branch starts, which separates "the trigger never schedules a build" from "the build queue is stuck".

## The cost, measured once

A layout card (#4174, the pricing desktop layout) could not use its preview. It was verified with hand-built local renders at 1440 and 390 instead - a render of the branch's own commit through `next dev` and Chrome, labelled as such on the card. That worked, but it is verification by hand rather than by default: every future layout card pays the same cost until the preview path works.

## How to reproduce the measurement

Read-only, no token in the repository:

```
GET https://api.cloudflare.com/client/v4/accounts/<account>/pages/projects/carrier-hound/deployments
```

Each result carries `environment`, `deployment_trigger.metadata.branch`, `deployment_trigger.metadata.commit_hash` and `latest_stage`. A deployment whose `latest_stage.name` is `queued` with `started_on: null` has never run.
