# Preview deployments are not building

**Observed 29 Dec 2026, 08:44Z to 09:25Z, on the `carrier-hound` Cloudflare Pages project.**

## What was seen

Twelve preview deployments were created for branch pushes in that window. **Every one of them is stuck at `queued` with `started_on: null`**, and none of the five stages (`queued`, `initialize`, `clone_repo`, `build`, `deploy`) has ever started on any of them.

| deployment | environment | branch | latest stage | started |
|---|---|---|---|---|
| `793a39b6` | preview | `pricing-desktop-three-cards` | queued / idle | never |
| `8fabe5be` | preview | `row-country-remote-arm` | queued / idle | never |
| `74014a3c` | preview | `ci/path-gated-matrix` | queued / idle | never |
| `8c457c70` | preview | `row-category-gate-signin` | queued / idle | never |
| `cc40111b` | preview | `cm/facet-stage-marks` | queued / idle | never |
| `c332f580` | preview | `row-evidence-page-cause-v2` | queued / idle | never |
| `85675b76` | preview | `row-rippling-fallback-visible-v2` | queued / idle | never |
| `7896d63f` | preview | `fix-review-gate-cancel` | queued / idle | never |
| `fe3b0118` | **production** | `main` (`89cd3f31`) | deploy / **success** | 09:29:33Z |

The production row is the comparison that matters: in the same window, on the same project, with the same `build_config`, a production deployment built and deployed normally. So this is not a project-wide build outage and not a bad commit.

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
