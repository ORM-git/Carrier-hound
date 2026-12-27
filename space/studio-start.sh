#!/usr/bin/env bash
# Run the extraction server inside a Lightning Studio, so the model lives on the same box as the worker's call.
#
# The worker only knows EXTRACT_URL, so a Studio needs nothing from the repo beyond this server:
#   EXTRACT_PROVIDER=space EXTRACT_URL=http://127.0.0.1:8080 npx tsx scripts/enrich-worker.ts
#
# Restart behaviour, which the worker is built around rather than against:
#   - A Studio stops when it is idle or its keep-alive lapses, and everything in memory goes with it.
#   - The worker health-checks /health BEFORE claiming a row (provider.ts), so a stopped Studio exits the run without
#     spending an attempt on any row. Nothing is lost; the cron fires again in 30 minutes.
#   - A row already claimed when the Studio dies mid-call keeps its claim until the lease lapses, then returns to
#     pending and is picked up by a later run. At most one row is in that state per concurrent worker.
#   - Nothing is cached between runs: the weights are downloaded once to MODEL_PATH and reused while the Studio lives.
set -euo pipefail

: "${MODEL_REPO:=ggml-org/gpt-oss-20b-GGUF}"
: "${MODEL_FILE:=gpt-oss-20b-MXFP4.gguf}"
: "${PORT:=8080}"
: "${MODEL_PATH:=/tmp/models/${MODEL_FILE}}"
export MODEL_REPO MODEL_FILE MODEL_PATH PORT

python -m pip install --quiet -r requirements.txt

if [ ! -f "$MODEL_PATH" ]; then
  mkdir -p "$(dirname "$MODEL_PATH")"
  python -c "import os; from huggingface_hub import hf_hub_download; p = hf_hub_download(repo_id=os.environ['MODEL_REPO'], filename=os.environ['MODEL_FILE'], local_dir=os.path.dirname(os.environ['MODEL_PATH'])); print('weights at', p)"
fi

# 127.0.0.1 on purpose: the worker runs on this box, and the endpoint is never exposed.
exec python -m uvicorn app:app --host 127.0.0.1 --port "$PORT"
