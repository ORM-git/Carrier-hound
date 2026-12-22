"""Row 21 salary amount / currency / period audit (Pack 5 A-1). OFFLINE, read-only.

Reads job records (normalized shape: salary_min, salary_max, currency, salary_period, salary_period_stated, salary_text,
optional source_period_label = the source's own pay-range title such as "Hourly rate") and emits flags with a reason and
the evidence numbers. It never fixes, fills or guesses: a period or currency the source did not state is reported as
null with a reason, and a magnitude check is skipped (null + reason) when no bounds are configured for the currency.
Design note: docs/dq-salary.md.

    python scripts/analysis/dq_salary.py            # report over scripts/fixtures/dq_salary_cases.json + repo corpus
"""
from __future__ import annotations

import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
CASES = ROOT / "scripts" / "fixtures" / "dq_salary_cases.json"

# ---------------------------------------------------------------- thresholds (documented in docs/dq-salary.md)
# Bounds mirror src/lib/salary/parser.ts validateSalaryScale() on main (read, not imported): Western currencies and INR.
# A currency without bounds is NOT checked (magnitude = null, "no bounds configured"), never measured with USD bounds.
WESTERN = {"hourly": (10, 600), "monthly": (800, 50_000), "yearly": (15_000, 1_500_000)}
CONFIG = {
    "maxMinRatio": 5,  # parser rejects max/min > 5
    "bounds": {
        **{c: WESTERN for c in ("USD", "EUR", "GBP", "CAD", "AUD", "CHF", "SGD", "NZD")},
        "INR": {"hourly": (100, 25_000), "monthly": (8_000, 2_500_000), "yearly": (100_000, 35_000_000)},
    },
}

# ISO 4217 active codes (2026 list, funds/metals codes excluded).
ISO4217 = set("""AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF
CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR
ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU
MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD
SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VED VES VND VUV WST XAF XCD XCG
XOF XPF YER ZAR ZMW ZWG""".split())
assert set(CONFIG["bounds"]) <= ISO4217

PERIODS = ("hourly", "monthly", "yearly")
# Unambiguous symbols only; "$" is shared by many currencies and never implies USD here.
SYMBOLS = {"€": "EUR", "£": "GBP", "₹": "INR", "¥": None, "₺": "TRY", "₩": "KRW", "₦": "NGN", "₱": "PHP", "₪": "ILS"}
LABEL_PERIOD = [("hourly", re.compile(r"\b(hour|hourly|hr)\b|/\s*hr?\b", re.I)),
                ("monthly", re.compile(r"\b(month|monthly|mo)\b|/\s*mo\b", re.I)),
                ("yearly", re.compile(r"\b(year|yearly|annual|annually|yr|p\.?a\.?)\b|/\s*yr\b", re.I))]


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _label_periods(label: str | None) -> list[str]:
    return [p for p, rx in LABEL_PERIOD if label and rx.search(label)]


def _text_currencies(text: str | None) -> list[str]:
    if not text:
        return []
    found = [c for c in re.findall(r"\b[A-Z]{3}\b", text) if c in ISO4217]
    found += [code for sym, code in SYMBOLS.items() if code and sym in text]
    return sorted(set(found))


def evaluate(rec: dict) -> dict:
    lo, hi = _num(rec.get("salary_min")), _num(rec.get("salary_max"))
    cur = rec.get("currency")
    cur = cur.strip().upper() if isinstance(cur, str) and cur.strip() else None
    period = rec.get("salary_period") if rec.get("salary_period") in PERIODS else None
    flags, notes = [], []

    def flag(code, reason, **evidence):
        flags.append({"code": code, "reason": reason, "evidence": evidence})

    if rec.get("salary_period") is not None and period is None:
        notes.append(f"salary_period {rec.get('salary_period')!r} is not one of {list(PERIODS)}: treated as not stated")
    if period and rec.get("salary_period_stated") is False:
        flag("period_set_but_not_stated", "salary_period is set but salary_period_stated is false (a default, not the source)",
             salary_period=period)
        period = None
    amounts = [a for a in (lo, hi) if a is not None]
    if not amounts:
        return {"id": rec.get("id"), "stated": {"min": None, "max": None, "currency": cur, "period": period},
                "magnitude": None, "notes": notes + ["no salary amount stated in source"], "flags": flags}

    for name, a in (("salary_min", lo), ("salary_max", hi)):
        if a is not None and a < 0:
            flag("negative_amount", f"{name} is negative", **{name: a})
        elif a == 0:
            flag("zero_amount", f"{name} is zero (a sentinel, not a salary)", **{name: a})
    if lo is not None and hi is not None:
        if lo > hi:
            flag("swapped_min_max", "salary_min is greater than salary_max", salary_min=lo, salary_max=hi)
        elif lo > 0 and hi / lo > CONFIG["maxMinRatio"]:
            flag("implausible_range_width", f"max/min ratio above {CONFIG['maxMinRatio']}",
                 salary_min=lo, salary_max=hi, ratio=round(hi / lo, 2))

    if cur is None:
        flag("currency_not_stated", "amounts present but no currency stated (never defaulted)")
    elif cur not in ISO4217:
        flag("currency_invalid", "currency is not an ISO 4217 code", currency=cur)
    in_text = _text_currencies(rec.get("salary_text"))
    if len(in_text) > 1 or (cur and in_text and in_text != [cur]):
        flag("currency_mismatch", "salary_text states a different or a second currency", currency=cur, salary_text_currencies=in_text)

    if period is None:
        notes.append("period not stated in source: left null, never guessed")

    pos = [a for a in amounts if a > 0]
    bounds = CONFIG["bounds"].get(cur) if cur else None
    magnitude = None
    if pos and bounds:
        sized = [p for p in PERIODS if all(bounds[p][0] <= a <= bounds[p][1] for a in pos)]
        if period:
            magnitude = "ok" if period in sized else "flagged"
            if magnitude == "flagged":
                flag("magnitude_implausible_for_period",
                     f"{period} label but amounts fit {sized or 'no configured period'} bounds",
                     period=period, amounts=pos, bounds=list(bounds[period]), fits=sized)
        else:
            notes.append(f"magnitude not checked: period not stated (amounts would fit {sized or 'no configured period'})")
        for lp in _label_periods(rec.get("source_period_label")):
            if lp not in sized:
                flag("label_amount_conflict", f"source label states {lp} but amounts fit {sized or 'no configured period'}",
                     source_period_label=rec.get("source_period_label"), amounts=pos, fits=sized)
    elif pos:
        notes.append(f"magnitude not checked: no bounds configured for currency {cur!r}")

    return {"id": rec.get("id"), "stated": {"min": lo, "max": hi, "currency": cur, "period": period},
            "magnitude": magnitude, "notes": notes, "flags": flags}


def honesty_violations(rec: dict, out: dict) -> list[str]:
    """Every value in out['stated'] must come from the record itself; anything else is a fabricated default."""
    bad = []
    st = out["stated"]
    if st["period"] is not None and (rec.get("salary_period") != st["period"] or rec.get("salary_period_stated") is False):
        bad.append(f"period {st['period']!r} not stated by source")
    src_cur = rec.get("currency").strip().upper() if isinstance(rec.get("currency"), str) and rec.get("currency").strip() else None
    if st["currency"] != src_cur:
        bad.append(f"currency {st['currency']!r} not stated by source")
    for k, f in (("min", "salary_min"), ("max", "salary_max")):
        if st[k] != _num(rec.get(f)):
            bad.append(f"{k} {st[k]!r} differs from source {rec.get(f)!r}")
    return bad


# ---------------------------------------------------------------- repo corpus (read-only views of existing fixtures)
def greenhouse_canary_records() -> list[dict]:
    """Raw Greenhouse pay_input_ranges from the #1072 canary fixture, mapped 1:1 (cents/100, title -> source label).
    Period is NOT derived from the title here: that is the adapter's job; the label is evidence only."""
    raw = json.loads((ROOT / "scripts/fixtures/python-greenhouse-canary.json").read_text(encoding="utf-8"))
    out = []
    for j in raw["jobs"]:
        for r in j.get("pay_input_ranges") or []:
            out.append({"id": f"greenhouse-canary:{j['id']}", "salary_min": r["min_cents"] / 100, "salary_max": r["max_cents"] / 100,
                        "currency": r.get("currency_type"), "salary_period": None, "source_period_label": r.get("title")})
    return out


def custom_connector_records() -> list[dict]:
    raw = json.loads((ROOT / "scripts/scraper/custom_connector/fixtures/expected.json").read_text(encoding="utf-8"))
    return [{"id": f"custom-connector:{k}:{j.get('source_job_id')}", **j} for k, v in raw.items() if isinstance(v, dict)
            for j in v.get("jobs", []) if j.get("salary_min") is not None or j.get("salary_max") is not None]


def load_cases() -> list[dict]:
    return json.loads(CASES.read_text(encoding="utf-8"))["cases"]


def report() -> dict:
    groups = {"fixture_cases": [c["record"] for c in load_cases()],
              "repo_corpus": greenhouse_canary_records() + custom_connector_records()}
    out = {}
    for g, recs in groups.items():
        counts: dict[str, int] = {}
        for r in recs:
            for f in evaluate(r)["flags"]:
                counts[f["code"]] = counts.get(f["code"], 0) + 1
        out[g] = {"records": len(recs), "flagged": sum(bool(evaluate(r)["flags"]) for r in recs), "flags": dict(sorted(counts.items()))}
    return out


if __name__ == "__main__":
    print(json.dumps(report(), indent=2))
    sys.exit(0)
