# The director pill: what the 13,794 rows actually are

Measured 23 Dec 2026 against `public.job_function_title_map` joined to active stamped jobs (facet: `is_active`, `status='active'`, not expired, not jobspy). Denominator: 13,794 jobs, 9,492 titles, in `Human Resource/Administrative/Legal` whose title carries the word "director".

## What the word table would do

| target category | jobs | titles |
| --- | --- | --- |
| Sales | 2,532 | 1,553 |
| Software/Internet/AI | 1,717 | 1,213 |
| Healthcare | 1,210 | 868 |
| Human Resource/Administrative/Legal (unchanged) | 693 | 475 |
| Finance | 529 | 335 |
| Marketing | 440 | 324 |
| Product | 425 | 294 |
| Consulting | 404 | 260 |
| Education and Training | 250 | 165 |
| Legal Services | 233 | 193 |
| Creative & Design | 145 | 91 |
| Customer Service | 107 | 76 |
| Accounting | 82 | 53 |
| Energy/Environmental | 44 | 37 |
| Public Sector and Government | 37 | 33 |
| Electrical Engineering | 36 | 18 |
| Real Estate/Architecture | 1 | 1 |
| **null** | **4,909** | **3,503** |

Of the 4,909 that end with no category: 3,090 jobs (2,234 titles) name no function word this taxonomy covers, and 1,819 (1,269 titles) name a word the taxonomy splits, such as "operations" (312), "strategic" (331), "program" (194), "project" (154).

So a restamp would move 13,101 rows: 8,192 into a named category and 4,909 into no category at all. 693 stay where they are.

## Top words behind each target

- Sales: account 627, sales 578, client 245, commercial 204, business 194, enterprise 162
- Software/Internet/AI: engineering 404, data 231, ai 174, technical 161, security 90, it 87
- Healthcare: medical 548, clinical 309, scientific 93, research 66, health 61
- Finance: finance 291, financial 62, fp&a 51, capital 24, credit 23
- Marketing: growth 128, media 110, social 76, brand 60
- Legal Services: compliance 69, legal 52, regulatory 42, counsel 34
- null: strategic 331, operations 312, no word 210, program 194, project 154, services 152

## Which rule causes it

The pill "Human Resource Manager/Director" accounts for 13,437 of the 13,794 jobs (97.4%, 9,256 titles). The rest come from the HR section rules: `over:HR.HR` 317 jobs, `over:HR.LEGAL` 20, `over:HR.ADMIN` 14, `pill:Executive Assistant` 5, `pill:Corporate Counsel` 1.

## Caveat

The targets come from a word table applied to the title, not from a human read of 13,794 titles. The named buckets are safe; the null bucket is where the table admits it cannot say, and a human read would move some of those into categories.
