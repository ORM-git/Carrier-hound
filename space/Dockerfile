# The model is baked into the image on purpose: a Space's storage is ephemeral, so weights downloaded at
# startup are downloaded again after every sleep and every rebuild. MODEL_REPO/MODEL_FILE are build args,
# which is what makes the model a slot: changing it is a rebuild with two different args.
FROM python:3.11-slim

# Llama 3.2 3B Instruct, Apache-2.0. Qwen2.5-3B is out on licence (non-commercial research licence).
# The bench winner among the Apache-2.0 candidates replaces these two args; nothing else in this file changes.
ARG MODEL_REPO=bartowski/Llama-3.2-3B-Instruct-GGUF
ARG MODEL_FILE=Llama-3.2-3B-Instruct-Q4_K_M.gguf
ARG MODEL_URL=

ENV PYTHONUNBUFFERED=1 \
    MODEL_REPO=${MODEL_REPO} \
    MODEL_FILE=${MODEL_FILE} \
    MODEL_PATH=/models/model.gguf \
    MODEL_CTX=8192 \
    MODEL_THREADS=2 \
    HF_HOME=/models/hf

RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Bake the weights in. hf_hub_download writes into HF_HOME, which stays in the image layer.
RUN mkdir -p /models && python - <<'PY'
import os
from huggingface_hub import hf_hub_download
repo = os.environ["MODEL_REPO"]
file = os.environ["MODEL_FILE"]
url = os.environ.get("MODEL_URL") or ""
if url:
    import urllib.request
    urllib.request.urlretrieve(url, "/models/model.gguf")
else:
    path = hf_hub_download(repo_id=repo, filename=file)
    os.replace(path, "/models/model.gguf")
print("baked", os.path.getsize("/models/model.gguf"), "bytes")
PY

COPY app.py .

EXPOSE 7860
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
    CMD curl -fsS http://localhost:7860/health || exit 1

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "7860"]
