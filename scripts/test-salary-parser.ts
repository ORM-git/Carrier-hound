import { parseSalary, formatSalary, formatSalaryUnlessUnknown, detectStatedPayPeriod } from '../src/lib/salary/parser';

const testCases = [
  // 1. Mangled cases that should be REJECTED (return null)
  { input: 'EUR 2,007 - 50,00,000', expected: null, desc: 'Corrupted year 2007 with mangled Indian grouping' },
  { input: '$2,025 - 5,00,00,000', expected: null, desc: 'Corrupted year 2025 with mangled Indian grouping' },
  { input: 'CAD 2,027 - 2,027', expected: null, desc: 'Graduation year 2027 repeated' },
  { input: '$2,022', expected: null, desc: 'Copyright year 2022' },
  { input: 'AUD 1,00,000 - 80,00,000', expected: null, desc: 'Mangled user count in London with AUD' },
  { input: '$1,107 - 2,024', expected: null, desc: 'Corrupted min with year 2024' },
  { input: 'Join our 2,500+ team members worldwide', expected: null, desc: 'Team member count' },
  { input: '401(k) matching up to 4%', expected: null, desc: 'Retirement 401(k)' },
  { input: 'Over 50,00,000 active users', expected: null, desc: 'User traffic' },
  { input: 'Founded in 2015 with $50M Series B', expected: null, desc: 'Funding & founding year' },

  // 2. Real valid salary cases that should be ACCEPTED & NORMALIZED
  {
    input: '$120,000 - $160,000',
    expected: { min: 120000, max: 160000, curr: 'USD', period: 'yearly', text: '$120,000 - $160,000 /yr' },
    desc: 'Standard US annual range',
  },
  {
    input: '$140k - $180k / year',
    expected: { min: 140000, max: 180000, curr: 'USD', period: 'yearly', text: '$140,000 - $180,000 /yr' },
    desc: 'US range with k suffix',
  },
  {
    input: 'Base Salary: $150,000 USD',
    expected: { min: 150000, max: 150000, curr: 'USD', period: 'yearly', text: '$150,000 /yr' },
    desc: 'Single salary with label and USD',
  },
  {
    input: '£60,000 - £80,000 per year',
    expected: { min: 60000, max: 80000, curr: 'GBP', period: 'yearly', text: '£60,000 - £80,000 /yr' },
    desc: 'UK GBP salary',
  },
  {
    input: '€65,000 - €85,000',
    expected: { min: 65000, max: 85000, curr: 'EUR', period: 'yearly', text: '€65,000 - €85,000 /yr' },
    desc: 'European EUR salary',
  },
  {
    input: '₹18,00,000 - ₹25,00,000 per annum',
    expected: { min: 1800000, max: 2500000, curr: 'INR', period: 'yearly', text: '₹18,00,000 - ₹25,00,000 /yr' },
    desc: 'Indian INR salary with Indian digit grouping',
  },
  {
    input: '20 - 35 LPA',
    expected: { min: 2000000, max: 3500000, curr: 'INR', period: 'yearly', text: '₹20,00,000 - ₹35,00,000 /yr' },
    desc: 'Indian LPA format',
  },
  {
    input: '$45 - $65 / hour',
    expected: { min: 45, max: 65, curr: 'USD', period: 'hourly', text: '$45 - $65 /hr' },
    desc: 'Hourly rate',
  },
  {
    input: 'CAD $110,000 - $140,000',
    expected: { min: 110000, max: 140000, curr: 'CAD', period: 'yearly', text: 'CA$110,000 - CA$140,000 /yr' },
    desc: 'Canadian CAD salary',
  },
  {
    input: 'AUD $120,000 - $150,000',
    expected: { min: 120000, max: 150000, curr: 'AUD', period: 'yearly', text: 'AU$120,000 - AU$150,000 /yr' },
    desc: 'Australian AUD salary',
  },
  // 3. Full description extraction tests
  {
    input: `About the Role:
We are looking for a Staff Software Engineer to join our Platform team.
Founded in 2015, we have over 2,500 team members and 50,000,000 active users.

Compensation:
The base salary range for this role is $180,000 - $225,000 USD per year.

Benefits:
- 401(k) matching up to 4%
- Comprehensive health, dental, and vision insurance`,
    expected: { min: 180000, max: 225000, curr: 'USD', period: 'yearly', text: '$180,000 - $225,000 /yr' },
    desc: 'Full job description with embedded compensation section',
  },
  // 2b. Decorated source ranges: the amount is unambiguous and the decoration is a trailing note.
  // Ashby and Lever both hand over the pay range with equity and commission notes attached, sometimes with an
  // en dash and a bullet separator, and the numbers are still the base range. These must not be dropped.
  {
    input: '$130,800 - $163,200 - Offers Equity',
    expected: { min: 130800, max: 163200, curr: 'USD', period: 'yearly', text: '$130,800 - $163,200 /yr' },
    desc: 'Comma range with a trailing equity note',
  },
  {
    input: '$255K - $405K - Offers Equity',
    expected: { min: 255000, max: 405000, curr: 'USD', period: 'yearly', text: '$255,000 - $405,000 /yr' },
    desc: 'K-suffixed range with a trailing equity note',
  },
  {
    input: '$318K - $485K - Offers Equity',
    expected: { min: 318000, max: 485000, curr: 'USD', period: 'yearly', text: '$318,000 - $485,000 /yr' },
    desc: 'Second K-suffixed range with a trailing equity note',
  },
  {
    input: '$155K \u2013 $236K \u2022 Offers Equity \u2022 Multiple Ranges',
    expected: { min: 155000, max: 236000, curr: 'USD', period: 'yearly', text: '$155,000 - $236,000 /yr' },
    desc: 'Ashby tier summary: en dash and bullet-separated equity notes',
  },
  {
    input: '$216K \u2013 $240K \u2022 Offers Equity \u2022 Offers Commission \u2022 Multiple Ranges',
    expected: { min: 216000, max: 240000, curr: 'USD', period: 'yearly', text: '$216,000 - $240,000 /yr' },
    desc: 'Ashby tier summary with both equity and commission notes',
  },

  // 2c. Negative cases that must stay blank. A total-OTE figure is a package, not base salary, and writing it
  // as base is worse than writing nothing; "Competitive" states no number at all.
  {
    input: '$110K - $120K - Total OTE with 70/30 split',
    expected: null,
    desc: 'Total OTE composite is not a base salary',
  },
  {
    input: '$110K \u2013 $120K \u2022 Offers Equity \u2022 Offers Commission \u2022 Total OTE with 70/30 split',
    expected: null,
    desc: 'Ashby OTE composite with equity and commission notes is not a base salary',
  },
  {
    input: 'Competitive',
    expected: null,
    desc: 'Competitive with no number',
  },
  // 2d. A base figure stated next to an OTE number is real pay. Recover the labelled base only; never let the
  // OTE number widen the range, and stay blank when a range sits next to "OTE" with no label saying it is base.
  {
    input: '$150K base; OTE: $200K',
    expected: { min: 150000, max: 150000, curr: 'USD', period: 'yearly', text: '$150,000 /yr' },
    desc: 'Base figure stated beside an OTE figure recovers the base, not the package',
  },
  {
    input: 'Base: $150K, OTE: $200K',
    expected: { min: 150000, max: 150000, curr: 'USD', period: 'yearly', text: '$150,000 /yr' },
    desc: 'Prefix-labelled base beside an OTE figure',
  },
  {
    input: '$150K - $180K base; OTE $200K',
    expected: { min: 150000, max: 180000, curr: 'USD', period: 'yearly', text: '$150,000 - $180,000 /yr' },
    desc: 'Base range beside an OTE figure keeps the base range and never widens to the OTE number',
  },
  {
    input: '$200K OTE',
    expected: null,
    desc: 'OTE alone states no base',
  },
  {
    input: '$150K - $180K + OTE',
    expected: null,
    desc: 'A range with no base label beside OTE is ambiguous and stays blank',
  },
  {
    input: `About Figma:
We are looking for a Recruiter based in Singapore.
In this role you will partner with hiring managers.
Founded in 2012. We have 1,500 employees worldwide.
&copy; 2022 Figma, Inc. All rights reserved.`,
    expected: null,
    desc: 'Full job description with no salary (only employee count and copyright 2022)',
  },
];

console.log('Running Salary Parser Test Suite...\n');
let passed = 0;
let failed = 0;

for (const t of testCases) {
  const result = parseSalary(t.input);
  if (t.expected === null) {
    if (result.salary_text === null && result.salary_min === null) {
      console.log(`✅ PASS: [${t.desc}] -> Rejected as null as expected`);
      passed++;
    } else {
      console.error(`❌ FAIL: [${t.desc}] -> Expected null but got:`, result);
      failed++;
    }
  } else {
    const isMinMatch = result.salary_min === t.expected.min;
    const isMaxMatch = result.salary_max === t.expected.max;
    const isCurrMatch = result.currency === t.expected.curr;
    const isPeriodMatch = result.salary_period === t.expected.period;
    const isTextMatch = result.salary_text === t.expected.text;

    if (isMinMatch && isMaxMatch && isCurrMatch && isPeriodMatch && isTextMatch) {
      console.log(`✅ PASS: [${t.desc}] -> ${result.salary_text}`);
      passed++;
    } else {
      console.error(`❌ FAIL: [${t.desc}] -> Got:`, result, 'Expected:', t.expected);
      failed++;
    }
  }
}

// -------------------------------------------------------------------------------------------
// 4. formatSalary Backwards Compatibility Tests (yearly, hourly, monthly, null, opt-in omitSuffix)
// -------------------------------------------------------------------------------------------
console.log('\nRunning formatSalary Backward Compatibility Tests...\n');

const formatTests = [
  {
    desc: 'formatSalary with explicit yearly period',
    actual: formatSalary(120000, 160000, 'USD', 'yearly'),
    expected: '$120,000 - $160,000 /yr',
  },
  {
    desc: 'formatSalary with explicit hourly period',
    actual: formatSalary(45, 65, 'USD', 'hourly'),
    expected: '$45 - $65 /hr',
  },
  {
    desc: 'formatSalary with explicit monthly period and INR',
    actual: formatSalary(50000, 80000, 'INR', 'monthly'),
    expected: '₹50,000 - ₹80,000 /mo',
  },
  {
    desc: 'formatSalary with null period (defaults to /yr)',
    actual: formatSalary(120000, 160000, 'USD', null as any),
    expected: '$120,000 - $160,000 /yr',
  },
  {
    desc: 'formatSalary with undefined period (defaults to /yr)',
    actual: formatSalary(120000, 160000, 'USD', undefined),
    expected: '$120,000 - $160,000 /yr',
  },
  {
    desc: 'formatSalary with omitted period argument (defaults to /yr)',
    actual: formatSalary(120000, 160000, 'USD'),
    expected: '$120,000 - $160,000 /yr',
  },
  {
    desc: 'formatSalary with opt-in omitSuffix: true (no /yr suffix)',
    actual: formatSalary(120000, 160000, 'USD', undefined, { omitSuffix: true }),
    expected: '$120,000 - $160,000',
  },
  {
    desc: 'formatSalary with single value and null period',
    actual: formatSalary(150000, null, 'USD', null as any),
    expected: '$150,000 /yr',
  },
];

for (const ft of formatTests) {
  if (ft.actual === ft.expected) {
    console.log(`✅ PASS: [${ft.desc}] -> "${ft.actual}"`);
    passed++;
  } else {
    console.error(`❌ FAIL: [${ft.desc}] -> Got "${ft.actual}", expected "${ft.expected}"`);
    failed++;
  }
}

const periodTests: Array<{ desc: string; actual: unknown; expected: unknown }> = [
  { desc: 'stated period: per month', actual: detectStatedPayPeriod('EUR 2,455 - 3,069 per month'), expected: 'monthly' },
  { desc: 'stated period: pro Monat', actual: detectStatedPayPeriod('2.455 - 3.069 EUR pro Monat'), expected: 'monthly' },
  { desc: 'stated period: mensile', actual: detectStatedPayPeriod('2.455 - 3.069 EUR lordi mensile'), expected: 'monthly' },
  { desc: 'stated period: par an', actual: detectStatedPayPeriod('45 000 - 55 000 EUR par an'), expected: 'yearly' },
  { desc: 'stated period: Jahresgehalt', actual: detectStatedPayPeriod('Jahresgehalt 45.000 - 55.000 EUR'), expected: 'yearly' },
  { desc: 'stated period: hourly', actual: detectStatedPayPeriod('EUR 18 - 24 per hour'), expected: 'hourly' },
  { desc: 'no period stated -> null', actual: detectStatedPayPeriod('EUR 2,455 - 3,069'), expected: null },
  { desc: 'experience years is not a period', actual: detectStatedPayPeriod('5 years of experience, EUR 2,455 - 3,069'), expected: null },
  { desc: 'conflicting periods -> null', actual: detectStatedPayPeriod('monthly gross, about 36k per year'), expected: null },
  { desc: 'unknown period prints no /yr', actual: formatSalaryUnlessUnknown(2455, 3069, 'EUR', undefined), expected: '€2,455 - €3,069' },
  { desc: 'known monthly keeps /mo', actual: formatSalaryUnlessUnknown(2455, 3069, 'EUR', 'monthly'), expected: '€2,455 - €3,069 /mo' },
  { desc: 'known yearly keeps /yr', actual: formatSalaryUnlessUnknown(65000, 85000, 'EUR', 'yearly'), expected: '€65,000 - €85,000 /yr' },
  { desc: 'unknown period with displayCurrency still prints no suffix', actual: formatSalaryUnlessUnknown(2455, 3069, 'EUR', undefined, { displayCurrency: 'EUR' }), expected: '€2,455 - €3,069' },
  { desc: 'known monthly with displayCurrency keeps /mo', actual: formatSalaryUnlessUnknown(2455, 3069, 'EUR', 'monthly', { displayCurrency: 'EUR' }), expected: '€2,455 - €3,069 /mo' },
  { desc: 'parseSalary: bare EUR monthly-sized range is not labelled yearly', actual: parseSalary('EUR 2,455 - 3,069', { isExplicitSalaryField: true }).salary_text, expected: null },
  { desc: 'parseSalary: explicit monthly EUR range', actual: parseSalary('EUR 2,455 - 3,069 per month', { isExplicitSalaryField: true }).salary_period, expected: 'monthly' },
];
for (const pt of periodTests) {
  if (JSON.stringify(pt.actual) === JSON.stringify(pt.expected)) {
    console.log(`PASS: [${pt.desc}] -> ${JSON.stringify(pt.actual)}`);
    passed++;
  } else {
    console.error(`FAIL: [${pt.desc}] -> Got ${JSON.stringify(pt.actual)}, expected ${JSON.stringify(pt.expected)}`);
    failed++;
  }
}

console.log(`\nResults: ${passed} passed, ${failed} failed out of ${testCases.length + formatTests.length + periodTests.length} tests.`);
if (failed > 0) process.exit(1);
