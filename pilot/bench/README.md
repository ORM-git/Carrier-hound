# 3B-class CPU extraction bench

Answers one question: which small model can turn a stored job posting into the fixed extraction
schema with the fewest invented values, on CPU, at a speed that survives hundreds of thousands of rows.

- Rows: `sample.json`, the same 500 stored postings the Groq pilot uses (bodies capped at 4,000 chars on ingest).
- Prompt: `prompt.txt`, one fixed schema: four sections, 6-11 keywords, a 217-315 character summary, and a
  fact grid (location, employment type, work model, seniority, salary, years).
- Scoring: `score.mjs`. Invention first, valid JSON second, speed third.
- Runner: `bench.mjs` (llama.cpp `llama-server`, OpenAI-compatible endpoint, temperature 0, no grammar).
- Bar: `groq_bar.mjs` runs the same prompt and scoring on the larger Groq model.

## How a row is scored

| metric | how |
|---|---|
| parse | the reply contains one JSON object that parses |
| schema | every key present with the right type, four sections, facts object with all six fields |
| strict | schema + 6-11 keywords + a 217-315 character summary |
| invented item | a section item whose content words are not in the posting (85% of tokens must appear, every number must appear) |
| invented keyword | the posting does not name it (plural and hyphen tolerant) |
| invented fact | the evidence quote is not a verbatim substring of the posting, or the number/level/currency is not in the quote |
| invented number | a number in the summary that the posting does not contain |
| missed | the posting states the field (deterministic oracle) and the model returned empty |

The miss oracles are rules, not a second model, so each field's `stated_rows` denominator is reported with
its miss rate. A field with a small denominator says little.

## Run

```bash
node pilot/bench/bench.mjs --model=qwen3-4b --limit=200 --budget-minutes=240 --threads=4
node pilot/bench/groq_bar.mjs --limit=120
```

Results land in `pilot/bench/results/<model>.json`, written after every row so a run that stops resumes
where it left off.
