import json, re, random, collections

core = [v['term'] for v in json.load(open('vocab.json'))]
HEALTH = ["patient care","dental","licensure","cpr","bls","cna","lpn","emr","ehr","hipaa","home health","hospice",
          "vital signs","medical records","infection control","wound care","medication administration","care plan",
          "geriatric","pediatric","rehabilitation","pharmacy","medical assistant","nurse practitioner",
          "registered nurse","charting","activities of daily living","phlebotomy","triage","acute care","clinical"]
vocab = core + [h for h in HEALTH if h not in core]

# Terms that are ordinary English or broad capability words: a hit only counts inside a requirement sentence.
GENERIC = {
 "agile","excel","security","onboarding","auditing","forecasting","prototyping","budgeting","valuation","recruiting",
 "machine learning","computer vision","data analysis","market research","product management","operations management",
 "financial analysis","financial modeling","content strategy","brand strategy","lead generation","growth marketing",
 "ui/ux","ui design","ux research","design systems","api design","software architecture","system design","sql","go",
 "express","spark","flask","swift","sketch","bootstrap","helm","rag","sem","shell","prisma","business development",
 "talent acquisition","content marketing","email marketing","social media marketing","affiliate marketing",
 "inbound marketing","search engine optimization","responsive design","clinical","patient care","training",
}
CUES = re.compile(r"(requir|must|proficien|experience|experienced|knowledge of|familiar|hands-on|skilled|expertis|expert in|"
                  r"ability to|you have|you are|years of|strong (in|with)|working with|background in|degree|qualification|"
                  r"preferred|nice to have|bonus|comfortable with|understanding of|track record|demonstrated|"
                  r"certified|certification|license|licensed|trained in|responsib)", re.I)
BOILER = re.compile(r"(we are|we're|our (focus|mission|platform|team)|we use|we build|is an? (ai|artificial intelligence|"
                    r"software|technology) company|helps companies|our customers|founded in|our product)", re.I)
ABOUT = re.compile(r"^\s*(about (us|the company|our company)|who we are|company (overview|description)|our (story|mission)|"
                   r"benefits|perks|why join)", re.I | re.M)

GUARDS = {
    'go':        (r'(golang|goroutine|backend|microservice|kubernetes|docker|python|rust|api|distributed)', 'case:Go'),
    'express':   (r'(node|nodejs|node\.js|express\.js|expressjs|api|middleware)', None),
    'spark':     (r'(apache spark|pyspark|hadoop|big data|etl)', None),
    'flask':     (r'(python|api|wsgi|django)', None),
    'swift':     (r'(ios|apple|xcode|swiftui|objective-c)', None),
    'sketch':    (r'(figma|wireframe|design|ux|ui)', 'case:Sketch'),
    'bootstrap': (r'(css|framework|frontend|tailwind|html)', None),
    'helm':      (r'(kubernetes|k8s|chart)', None),
    'rag':       (r'(retrieval|llm|embedding|vector|genai|openai)', None),
    'sem':       (r'(ppc|google ads|adwords|marketing|search engine)', None),
    'shell':     (r'(bash|script|unix|linux|command)', None),
    'security':  (r'(infosec|cyber|vulnerab|threat|compliance|soc\b|penetration)', None),
    'onboarding':(r'(employee|new hire|hr|client|customer)', None),
    'auditing':  (r'(audit|sox|internal control|compliance|financial statement)', None),
    'forecasting':(r'(forecast|budget|financial model|demand planning|sales pipeline)', None),
    # added after the first read: the six that were 6 of the 12 errors
    'agile':     (r'(scrum|sprint|kanban|methodolog|ceremon|iterative|backlog|story point)', None),
    'excel':     (r'(ms excel|microsoft excel|excel (spreadsheet|pivot|formula|vlookup|model)|spreadsheet|pivot table)', 'case:Excel'),
    'prisma':    (r'(prisma (orm|client|schema|migrat)|orm|typescript|node)', None),
    'sql':       (r'(sql (server|query|database|script|report)|mysql|postgres|postgresql|database|query|queries|etl|data warehouse|snowflake|bigquery)', None),
    'valuation': (r'(valuation (model|method|analysis|of (the )?company)|dcf|comparable|financial model|equity|wacc|terminal value)', None),
    'budgeting': (r'(budget|forecast|financial planning|p&l|cost control|variance|expense)', None),
}

def term_regex(term):
    return re.compile(r'(?<![A-Za-z0-9_])' + re.escape(term) + r'(?![A-Za-z0-9_])', re.I)

def sentence_at(body, i, j):
    s = max(body.rfind('.', 0, i), body.rfind('\n', 0, i), body.rfind(';', 0, i)) + 1
    e = min([x for x in (body.find('.', j), body.find('\n', j), body.find(';', j)) if x != -1] or [len(body)])
    return body[s:e]

def in_about_section(body, pos):
    last = None
    for m in ABOUT.finditer(body):
        if m.start() <= pos: last = m.start()
        else: break
    if last is None: return False
    # an about/benefits header owns the next 1500 characters unless another header follows
    nxt = min([m.start() for m in re.finditer(r'^\s*\w[\w /&]{2,40}\s*:?\s*$', body[last+1:], re.M)] or [len(body)])
    return pos - last < min(1500, nxt)

BENEFIT = re.compile(r"(benefit|insurance|401\(k\)|pto|paid time off|vision|coverage|perks|wellness stipend)", re.I)


EXTRA = {
 'gcp': (r"(google cloud|bigquery|gke|vertex|cloud platform|cloud environments|cloud providers|gcp)", r"(good clinical practice|ich\b|cfr\b|clinical trial)"),
 'emr': (r"(electronic|medical record|ehr|patient|chart|clinic)", r"(asca|geb\u00fchren|insurance scheme)"),
 'snowflake': (r"(data warehouse|snowpark|query|analytics|bi\b|warehouse|etl)", r"(customers like|clients include|trusted by)"),
}

TAG = re.compile(r'<[^>]{0,2000}>')

def strip_html(b):
    return TAG.sub(' ', b)

def find(term, body):
    body = strip_html(body)
    m = term_regex(term).search(body)
    if not m: return None
    seg = body[max(0, m.start()-300): m.end()+300]
    win = body[max(0, m.start()-140): m.end()+140]
    if BENEFIT.search(win): return None
    if term == 'dental' and not re.search(r"(dental (assistant|hygien|practice|office|clinic|care|surg|lab|technician|insurance plan)|dentist|oral (health|surg)|denture|orthodont)", win, re.I): return None
    if term == 'clinical' and not re.search(r"(patient|trial|nurse|medical|physician|hospital|care|therapy|diagnos)", win, re.I): return None
    if term == 'salesforce' and re.search(r"(at salesforce|salesforce,? (we|is)|join salesforce)", win, re.I): return None
    if term == 'go' and re.search(r"\bGo\s+(beyond|to|above|through|back|from|into|ahead|out|up|down|with)\b", win): return None
    g = GUARDS.get(term)
    if g:
        cue, mode = g
        if mode == 'case:Go' and not re.search(r'\bGo\b', seg): return None
        if mode == 'case:Excel' and not re.search(r'\bExcel\b', seg): return None
        if mode == 'case:Sketch' and not re.search(r'\bSketch\b', seg): return None
        if not re.search(cue, seg, re.I): return None
    ex = EXTRA.get(term)
    if ex:
        need, ban = ex
        if not re.search(need, win, re.I): return None
        if ban and re.search(ban, win, re.I): return None
    if term in GENERIC:
        sent = sentence_at(body, m.start(), m.end())
        if not CUES.search(sent): return None
        if BOILER.search(sent): return None
        if in_about_section(body, m.start()): return None
    return m

pilot = json.load(open('pilot2.json'))
old = set(r['id'] for r in json.load(open('pilot.json')))
rows = [r for r in pilot if r.get('body') and len(r['body'].strip()) >= 200]
fresh = [r for r in rows if r['id'] not in old]

hits = collections.Counter(); per_row = []
for r in rows:
    body = r['body']; found = []
    for t in vocab:
        m = find(t, body)
        if m: found.append((t, sentence_at(body, m.start(), m.end()).strip()[:200], t in HEALTH)); hits[t]+=1
    per_row.append((r['id'], r['title'], r['category'], found))
matched = [x for x in per_row if x[3]]
health_hits = sum(1 for x in matched for f in x[3] if f[2])
print(json.dumps({"rows_with_body": len(rows), "rows_matched": len(matched),
  "share_matched": round(len(matched)/len(rows),3),
  "avg_skills_per_matched_row": round(sum(len(x[3]) for x in matched)/max(1,len(matched)),2),
  "healthcare_term_hits": health_hits,
  "top15": hits.most_common(15)}, indent=1))
random.seed(11)
pool = [x for x in matched if x[0] in {r['id'] for r in fresh}]
json.dump(random.sample(pool, min(50,len(pool))), open('samples3.json','w'))
print("fresh rows", len(fresh), "fresh matched", len(pool), "sampled", min(50,len(pool)))
