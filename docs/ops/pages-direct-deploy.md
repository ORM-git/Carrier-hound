# Pages Direct Deploy (manual incident bypass)

`.github/workflows/pages-direct-deploy.yml` deploys the site to Cloudflare Pages
without going through Cloudflare Workers Builds. Use it when the Pages build
queue is stuck (e.g. the 2026-12-05 WNAM incident left every deployment,
production included, queued for over an hour with no builds starting).

## What it does

1. Checks out the chosen ref (default: tip of `main`).
2. Pulls the project's plain_text build-time env vars from the Pages API (the
   same values the normal Pages build gets) and builds with the exact project
   build command: `node scripts/cloudflare-prebuild.mjs && npx @cloudflare/next-on-pages`.
   secret_text values are never read; they are runtime-only and stay in the
   Pages project.
3. Records the currently live production deployment id (rollback anchor).
4. Direct-uploads `.vercel/output/static` with `wrangler pages deploy`:
   - `target=preview`: alias branch `direct-run<id>` (a safe probe that changes
     nothing public; also proves the API accepts direct upload on this project).
   - `target=production`: branch `main`, which serves careermonke.com.
5. Verifies: deployment stage reaches success, then HTTP 200 on the alias URL
   (preview) or careermonke.com (production).

## One-time setup

Repo secret `CLOUDFLARE_API_TOKEN` with permission **Account: Cloudflare Pages:
Edit** scoped to the account that owns carrier-hound. Use a dedicated CI token
(named e.g. `carrier-hound-ci-direct-deploy`), not a personal one.

## Usage

Actions -> "Pages Direct Deploy (manual, incident bypass)" -> Run workflow.

Always run `target=preview` first and confirm it verifies. The workflow refuses
a production run unless the same SHA already has a successful preview
deployment. Then run `target=production`.

## Rollback

Cloudflare dashboard -> Pages -> carrier-hound -> Deployments -> the rollback
anchor id printed by the workflow -> "Rollback to this deployment". Or re-run
the workflow with `ref=<previous good SHA>`, `target=production`.

## Notes

- Concurrency group `pages-direct-deploy` prevents overlapping manual deploys.
- The workflow is manual-only (workflow_dispatch); it never runs on push.
- Once the normal Pages pipeline is healthy, prefer merging through it again;
  this workflow stays in the repo as an emergency path.
