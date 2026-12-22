---
title: CareerMonke extraction
emoji: 🧩
colorFrom: gray
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
---

# CareerMonke extraction service

Serves `job-extraction-v1` for one posting body at a time. Called by the enrichment worker in the main repo; not a
public API.

- `GET /health` - `{ok, contract_version, model_repo, model_file, model_loaded, ctx}`. UptimeRobot pings this so the
  Space does not sleep.
- `POST /extract` - `{text, title?}` plus `Authorization: Bearer <EXTRACT_AUTH_TOKEN>` when that secret is set.
  Returns `{extraction, dropped_unevidenced, seconds, usage, model}`.

The Space is public because an external ping cannot reach a private one. Access control is the bearer token, not the
visibility, so `EXTRACT_AUTH_TOKEN` must be set in the Space's secrets before the worker points at it.

The model is a build arg (`MODEL_REPO`, `MODEL_FILE`), not code. Swapping it is a rebuild. Weights are downloaded during
the build, so a sleeping Space wakes without pulling them again.
