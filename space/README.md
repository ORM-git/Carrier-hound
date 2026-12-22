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

## Lightning Studio

`studio-start.sh` runs this same server on a Studio box, so the model sits next to the worker and no hosted API is
involved. The worker reaches it at `EXTRACT_URL=http://127.0.0.1:8080`; nothing else changes, because the worker only
knows that variable and the `/health` and `/extract` contract above.

The default weights are `ggml-org/gpt-oss-20b-GGUF` / `gpt-oss-20b-MXFP4.gguf`, the same model the pilot measured, so a
Studio run is comparable to the pilot numbers. MXFP4 needs a recent llama-cpp-python; if the loader refuses the file,
point `MODEL_REPO`/`MODEL_FILE` at a Q8_0 or Q4_K_M GGUF instead and expect the pilot's numbers not to carry over.

Studio lifecycle versus the worker:

- The Studio stops when idle, taking the loaded model with it. The worker probes `/health` before claiming anything, so
  a stopped Studio ends the run with no row charged an attempt.
- A row claimed while the Studio dies keeps its claim until the lease lapses and then returns to pending.
- Weights download once to `MODEL_PATH` and are reused for the life of the Studio.

Not yet run on a Studio: `platform.lightning.ai/api/v1` returns 403 "this API is not available during maintenance" for
a valid key on 22 Dec, so this script is written against the server the Docker Space uses, not against a live Studio.
