// Fixture set for the flag-matrix integration suite (flagMatrix.test.ts). Pure data, no I/O.
// Signed-in users u1/u2 save "Frontend Developer" in India (engineering). The jobs cover the strict pool, a
// row 50 twin (known vs unknown requirements), role-tier widened jobs and on-site US rows that never widen in
// (owner 9 Dec: the other-countries tier is worldwide/open remote only).
export const MATRIX_NOW = new Date("2026-12-01T09:00:00.000Z");

const job = (id: string, title: string, country: "IN" | "US", daysAgo: number, o: Record<string, unknown> = {}) => ({
  id, title, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: false, remote_scope: "onsite", job_type: "full-time",
  location: country === "IN" ? "Bengaluru, India" : "Austin, TX", country_code: country, country, salary_min: 100000, salary_max: 120000, currency: "USD",
  salary_period: "year", salary_text: "$100k - $120k", source_type: "direct", source: "direct", status: "active", is_active: true,
  posted_at: new Date(MATRIX_NOW.getTime() - daysAgo * 864e5).toISOString(), created_at: new Date(MATRIX_NOW.getTime() - daysAgo * 864e5).toISOString(), ...o,
});

const UNKNOWN_REQUIREMENTS = { job_type: null, salary_min: null, salary_max: null, salary_text: null, currency: null, salary_period: null, remote_scope: null, remote_eligibility: null };

export const MATRIX_JOBS = [
  job("m-strict-1", "Frontend Developer", "IN", 1),
  job("m-strict-2", "Senior Frontend Engineer", "IN", 3),
  job("m-twin-known", "React Developer", "IN", 2),
  job("m-twin-unknown", "React Developer", "IN", 2, UNKNOWN_REQUIREMENTS),
  job("m-geo-us", "Frontend Developer", "US", 1),
  job("m-occ-in", "Account Executive", "IN", 1, { category: "sales" }),
  job("m-occ-us", "Sales Manager", "US", 4, { category: "sales" }),
];

export const MATRIX_PREFS = ["u1", "u2"].map((user_id) => ({
  user_id, roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"],
}));

/** [name, query string, bearer token or null]. Run in this order; each is requested twice per state (miss, then hit). */
export const MATRIX_CASES: Array<[string, string, string | null]> = [
  ["u1 all", "pageSize=50", "tok-u1"],
  ["u1 page 1 of 2", "pageSize=3&page=1", "tok-u1"],
  ["u1 page 2 of 2", "pageSize=3&page=2", "tok-u1"],
  ["u1 last 7 days", "pageSize=50&datePosted=7d", "tok-u1"],
  ["u1 explicit country IN", "pageSize=50&country_code=IN", "tok-u1"],
  ["u2 all", "pageSize=50", "tok-u2"],
  ["guest all", "pageSize=50&country_code=all", null],
];
