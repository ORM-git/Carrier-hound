# Skill extraction: three tightenings, measured

Measured 24 Dec 2026 on two samples of active rows that carry description text and an empty skills array.

| sample | rows | yield (>=1 skill) | instances | precision (hand read) |
| --- | --- | --- | --- | --- |
| first slice | 517 | 149 (28.8%) before, 103 (19.9%) after | 325 | ~78% before, ~96% on 100 rows after |
| second slice, before the six-name gate | 2,185 | 521 (23.8%) | 1,372 | ~91% on 200 rows |
| second slice, after the six-name gate | 2,185 | 469 (21.5%) | 1,284 | ~97% on 200 rows |

The second sample is the honest one: bigger, and it carries the healthcare, trades, education and admin roles that the first slice underrepresented. 91% is below the 95% bar, so this is not shippable as it stands.

## What the three rules do

1. **Boilerplate pages.** A page that is not a posting ("Join Our Talent Network", "talent pool", "general application", "don't see the role you want") extracts nothing. Caught 4 pages in the second slice, one of which carried four false skills.
2. **Ordinary English that is also a skill name** (Recruiting, Onboarding, Forecasting, Budgeting, Auditing, Product Management, Data Analysis, ...). Counts only inside a requirements construction ("experience with", "proficiency in", "knowledge of", "you will use", a qualifications heading) or when the title itself names it. 211 rejections in the second slice, 68 in the first.
3. **Domain-crossing tool nouns.** The per-field gate already existed; three gates were wrong. SAP's own pattern admitted any title containing "engineer", which is how a Structural Engineer got SAP. HRIS is now gated to HR/people/payroll titles and LLM to AI/ML titles, which removes HRIS from an Identity Platform Engineer and LLM from an EDI Developer. 151 rejections in the second slice.

## The six-name gate (added after the 200-row read)

Security, Talent Acquisition, Recruiting, Lead Generation, PPC, Airflow, Tableau, Photoshop and CSS now carry a per-field gate like the existing tool gates. Security needs a security/infrastructure/IT title ("engineer" alone is not enough - that was the leak), the HR names need an HR title, the marketing names need a marketing title, Airflow and Tableau need a data/analytics title, Photoshop a creative one, and CSS a web/software one. Cost: 52 rows of yield (23.8% to 21.5%) and 88 instances; field rejections rose from 151 to 301.

## The tail that was still wrong before the gate

About 48 false instances in the 200 rows read, concentrated in six names rather than spread:

- **Security** on anything with the word in prose: Software Engineer, Senior QA Engineer, Aircraft Sustainment Engineer, Laboratory Engineer, IT Operations Specialist, Partner Development Manager. About 15 of the 48.
- **Talent Acquisition** on Chief of Staff, People Practitioner, Vietnamese Medical Interpreter.
- **CSS** on Advanced Practice Provider - NP or PA, three times.
- **Lead Generation** and **Recruiting** on Personal Training Manager, District Personal Training Manager.
- **Airflow**, **Tableau**, **Photoshop**, **PPC** on Makerspace Fellow, Fulfillment Supervisor, YouTube Strategy Associate, Manufacturing Test Lead.

The next change is the same per-field gate extended to those six names, not a new mechanism.

## Cost

0.39 ms per row for a full description read (8,000 characters, 170 compiled patterns). At 13,000 rows a day that is about five seconds of CPU; at 100,000 rows a day, under a minute. Reading the description at ingest is a precision decision, not a performance one.
