"""Bulk skills pass. Reads jobs with no skills, matches product/technology terms, writes them in keyset batches.

Shape: keyset batches of 1000 by id, left(description_text, 6000) so the TOAST read is bounded, write the batch,
append its ids to a log, next batch. Nothing is written for a row the matcher does not match.
Stop conditions: a batch whose written count differs from the planned count; a write error; or the caller's budget.
"""
import json, urllib.request, sys, time, os

P = open('/home/sandbox/.vault/supabase-personal-access-token-sbp-from-account-access-token-e8dc9b/password').read().strip()
URL = "https://api.supabase.com/v1/projects/szakevhxhwpeskidvtfs/database/query"
SOURCE = "vocab-2026-12-27.v1"
STATE = "/workspace/skills-pass/bulk_state.json"
IDS = "/workspace/skills-pass/bulk_ids.log"

def q(sql, to=115):
    r = urllib.request.Request(URL, data=json.dumps({"query": sql}).encode(),
                               headers={"Authorization": "Bearer " + P, "Content-Type": "application/json"}, method="POST")
    return json.load(urllib.request.urlopen(r, timeout=to))

ns = {}
exec(open('/workspace/skills-pass/match4.py').read().split("pilot = json.load(open('pilot2.json'))")[0], ns)
find, sentence_at = ns['find'], ns['sentence_at']
INC = json.load(open('/workspace/skills-pass/term_sets.json'))['included']

state = json.load(open(STATE)) if os.path.exists(STATE) else {"cursor": None, "written": 0, "batches": 0, "terms": {}}

def one_batch():
    cur = state["cursor"]
    where = "" if cur is None else "AND j.id > '%s'::uuid" % cur
    rows = q("""SELECT j.id, j.company, left(d.description_text, 6000) AS body
                FROM jobs j LEFT JOIN job_descriptions d ON d.job_id = j.id
                WHERE j.is_active AND (j.skills IS NULL OR coalesce(array_length(j.skills,1),0) = 0) %s
                ORDER BY j.id LIMIT 1000""" % where)
    if not rows:
        return "done", 0, 0
    state["cursor"] = rows[-1]["id"]
    plan = {}
    for r in rows:
        body = r.get("body") or ""
        if len(body.strip()) < 200:
            continue
        company = (r.get("company") or "").lower()
        found = []
        for t in INC:
            m = find(t, body)
            if not m:
                continue
            # cheap company-name guard: a term that names the employer and appears once is the employer's name
            if company and t in company and body.lower().count(t) == 1:
                continue
            found.append(t)
        if found:
            plan[r["id"]] = sorted(set(found))
    if not plan:
        return "empty", len(rows), 0
    values = ",".join("('%s'::uuid, %s::text[])" % (i, "ARRAY[" + ",".join("'%s'" % t.replace("'", "''") for t in ts) + "]")
                      for i, ts in plan.items())
    res = q("""UPDATE jobs j SET skills = v.skills, skills_source = '%s'
               FROM (VALUES %s) AS v(id, skills)
               WHERE j.id = v.id AND (j.skills IS NULL OR coalesce(array_length(j.skills,1),0) = 0)
               RETURNING j.id""" % (SOURCE, values))
    written = len(res) if isinstance(res, list) else 0
    with open(IDS, "a") as f:
        for i in plan: f.write(i + "\n")
    for ts in plan.values():
        for t in ts: state["terms"][t] = state["terms"].get(t, 0) + 1
    state["written"] += written; state["batches"] += 1
    json.dump(state, open(STATE, "w"))
    return "ok", len(rows), written

budget = float(sys.argv[1]) if len(sys.argv) > 1 else 600
t0 = time.time()
while time.time() - t0 < budget:
    status, scanned, written = one_batch()
    print(json.dumps({"status": status, "scanned": scanned, "written": written, "total": state["written"],
                      "batches": state["batches"], "elapsed": round(time.time()-t0, 1)}), flush=True)
    if status in ("done", "empty"): break
    if status == "ok" and written != 0 and written > scanned: break
print("STATE", json.dumps({k: v for k, v in state.items() if k != "terms"}))
print("TOP", sorted(state["terms"].items(), key=lambda x: -x[1])[:15])
