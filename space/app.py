"""
Extraction service for the enrichment worker.

One endpoint that matters: POST /extract takes a posting body and returns the job-extraction-v1 object.
The model is a slot: MODEL_REPO and MODEL_FILE are build args, so choosing a different model is a rebuild,
not a rewrite. Nothing about the contract lives here - the caller validates against
src/lib/jobs/extraction/contract.ts and decides what may be written.

Two rules are enforced on this side as well, because a model asked to invent will invent:
- decoding is constrained to the schema, so the shape cannot drift;
- a quote that is not in the posting is stripped of its item before the response leaves, so the caller
  never has to trust the model about its own evidence.
"""
from __future__ import annotations

import json
import os
import re
import time
from typing import Any

from fastapi import FastAPI, Header, HTTPException
from llama_cpp import Llama
from pydantic import BaseModel

CONTRACT_VERSION = "job-extraction-v1"
MODEL_REPO = os.environ.get("MODEL_REPO", "")
MODEL_FILE = os.environ.get("MODEL_FILE", "")
MODEL_PATH = os.environ.get("MODEL_PATH", "/models/model.gguf")
CTX = int(os.environ.get("MODEL_CTX", "8192"))
THREADS = int(os.environ.get("MODEL_THREADS", "2"))
AUTH_TOKEN = os.environ.get("EXTRACT_AUTH_TOKEN", "")
MAX_BODY_CHARS = int(os.environ.get("MAX_BODY_CHARS", "12000"))

SYSTEM_PROMPT = """You extract structured facts from one job posting. You are graded on evidence, not on completeness.

Rules, in order of importance:
1. Every section item and every keyword must carry a quote copied exactly from the posting, plus the 1-based line number it came from. If you cannot copy a quote, do not write the item.
2. If the posting does not state something, leave it out. An empty section is correct when the posting has no such section. A null with confidence "unknown" is correct when a fact is not stated. Never fill a gap with what is typical for the role.
3. Section text is the posting's own wording, lightly cleaned: trailing periods removed, no rewriting, no merging two bullets into one.
4. keywords: 6 to 11 terms, 1 to 4 words each, Title Case, singular, each traceable to a requirement or responsibility. Assign them from the text; do not copy the employer's own keyword line.
5. summary: plain prose, no bullet points, no marketing, and HARD LIMIT 315 characters including spaces. Aim for 260. Say what the person will do and what the role needs. Count the characters: a summary of 403 characters is rejected and the whole row is thrown away, so write three sentences, then cut it to under 300 characters.
6. facts: confidence is "stated" when the posting says it and you quote it, "inferred" only for seniority_band, work_model and employment_type and only with a one-phrase basis, "unknown" otherwise with a null value. A seniority band you worked out from the title is "inferred", never "stated".

7. Return one JSON object and nothing else: no prose before or after it, no markdown fences. The object must match the schema you were given exactly.

The object has exactly these keys and no others:
{"contract_version":"job-extraction-v1",
 "sections":{"responsibilities":[{"text":"...","evidence":[{"line":1,"quote":"..."}]}],"required":[],"preferred":[],"benefits":[]},
 "keywords":[{"term":"...","evidence":[{"line":1,"quote":"..."}]}],
 "summary":"...",
 "facts":{"location":{"value":null,"confidence":"unknown"},"employment_type":{"value":null,"confidence":"unknown"},
          "work_model":{"value":null,"confidence":"unknown"},"seniority_band":{"value":null,"confidence":"unknown"},
          "salary":{"value":null,"confidence":"unknown"},"years_experience":{"value":null,"confidence":"unknown"},
          "travel_percent":{"value":null,"confidence":"unknown"}}}
Every section is present even when empty. Every fact is present even when unknown. Do not add notes, commentary, explanations or extra keys - anything outside this shape is discarded and the whole row is thrown away.

Types, exactly:
- location: a string, or null.
- employment_type: one of full_time, part_time, contract, temporary, internship, volunteer, other.
- work_model: one of onsite, hybrid, remote.
- seniority_band: one of intern, entry, associate, mid, senior, lead, manager, director, executive.
- salary: an object {min, max, currency, period} where min and max are JSON numbers or null, currency is a three-letter code such as USD, and period is one of year, month, day, hour. Numbers are numbers, never strings, and never with a currency symbol or a comma inside them.
- years_experience: an object {min, max}, both JSON numbers or null. "5+ years" is min 5 and max null.
- travel_percent: a JSON number from 0 to 100, or null.
Every fact has value, confidence, and evidence or basis. If confidence is "inferred" you MUST include a basis: one short phrase naming what you inferred it from, for example "title says Senior". If you cannot write a basis in one phrase, the confidence is "unknown" and the value is null. If confidence is "stated" you MUST include the quote that says it. A fact with confidence "inferred" and no basis is thrown away, and so is a fact whose value has the wrong type.
"""

RESPONSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["contract_version", "sections", "keywords", "summary", "facts"],
    "properties": {
        "contract_version": {"const": CONTRACT_VERSION},
        "sections": {
            "type": "object",
            "additionalProperties": False,
            "required": ["responsibilities", "required", "preferred", "benefits"],
            "properties": {
                key: {
                    "type": "array",
                    "maxItems": 40,
                    "items": {
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["text", "evidence"],
                        "properties": {
                            "text": {"type": "string"},
                            "evidence": {
                                "type": "array",
                                "minItems": 1,
                                "maxItems": 3,
                                "items": {
                                    "type": "object",
                                    "additionalProperties": False,
                                    "required": ["line", "quote"],
                                    "properties": {"line": {"type": "integer"}, "quote": {"type": "string"}},
                                },
                            },
                        },
                    },
                }
                for key in ("responsibilities", "required", "preferred", "benefits")
            },
        },
        "keywords": {
            "type": "array",
            "minItems": 6,
            "maxItems": 11,
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["term", "evidence"],
                "properties": {
                    "term": {"type": "string"},
                    "evidence": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 3,
                        "items": {
                            "type": "object",
                            "additionalProperties": False,
                            "required": ["line", "quote"],
                            "properties": {"line": {"type": "integer"}, "quote": {"type": "string"}},
                        },
                    },
                },
            },
        },
        "summary": {"type": "string"},
        "facts": {"type": "object"},
    },
}

app = FastAPI(title="job-extraction", version=CONTRACT_VERSION)
_llm: Llama | None = None


def llm() -> Llama:
    global _llm
    if _llm is None:
        _llm = Llama(
            model_path=MODEL_PATH,
            n_ctx=CTX,
            n_threads=THREADS,
            n_batch=256,
            verbose=False,
        )
    return _llm


class ExtractRequest(BaseModel):
    text: str
    title: str | None = None


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip().lower()


def _quote_present(quote: str, normalized_body: str) -> bool:
    q = _norm(quote)
    return len(q) >= 3 and q in normalized_body


def _drop_unevidenced(payload: dict[str, Any], body: str) -> tuple[dict[str, Any], int]:
    """Strip anything whose quote is not in the posting. Returns the payload and how many items were dropped.
7. Return one JSON object and nothing else: no prose before or after it, no markdown fences. The object must match the schema you were given exactly.
"""
    normalized = _norm(body)
    dropped = 0
    for key, items in (payload.get("sections") or {}).items():
        kept = []
        for item in items or []:
            evidence = [e for e in (item.get("evidence") or []) if _quote_present(str(e.get("quote", "")), normalized)]
            if evidence:
                item["evidence"] = evidence
                kept.append(item)
            else:
                dropped += 1
        payload["sections"][key] = kept
    keywords = []
    for kw in payload.get("keywords") or []:
        evidence = [e for e in (kw.get("evidence") or []) if _quote_present(str(e.get("quote", "")), normalized)]
        if evidence:
            kw["evidence"] = evidence
            keywords.append(kw)
        else:
            dropped += 1
    payload["keywords"] = keywords
    return payload, dropped


@app.get("/health")
def health() -> dict[str, Any]:
    loaded = _llm is not None
    return {
        "ok": True,
        "contract_version": CONTRACT_VERSION,
        "model_repo": MODEL_REPO,
        "model_file": MODEL_FILE,
        "model_loaded": loaded,
        "ctx": CTX,
    }


@app.post("/extract")
def extract(req: ExtractRequest, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    if AUTH_TOKEN:
        if not authorization or authorization != f"Bearer {AUTH_TOKEN}":
            raise HTTPException(status_code=401, detail="unauthorized")
    body = (req.text or "").strip()
    if len(body) < 200:
        raise HTTPException(status_code=422, detail="posting body too short to extract")
    body = body[:MAX_BODY_CHARS]
    numbered = "\n".join(f"{i+1}\t{line}" for i, line in enumerate(body.split("\n")))

    started = time.time()
    result = llm().create_chat_completion(
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": f"Posting title: {req.title or '(none)'}\n\nNumbered posting lines:\n{numbered}"},
        ],
        temperature=0.0,
        top_p=1.0,
        max_tokens=2048,
        response_format={"type": "json_object", "schema": json.dumps(RESPONSE_SCHEMA)},
    )
    raw = result["choices"][0]["message"]["content"]
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=502, detail=f"model returned invalid JSON: {exc}") from exc

    payload, dropped = _drop_unevidenced(payload, body)
    payload.setdefault("contract_version", CONTRACT_VERSION)
    return {
        "extraction": payload,
        "dropped_unevidenced": dropped,
        "seconds": round(time.time() - started, 2),
        "usage": result.get("usage", {}),
        "model": {"repo": MODEL_REPO, "file": MODEL_FILE},
    }
