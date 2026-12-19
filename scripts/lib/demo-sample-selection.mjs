/**
 * scripts/lib/demo-sample-selection.mjs
 *
 * Which rows a category contributes to the demo sample.
 *
 * Pure, and separate from the script that fetches, so the rule can be tested without a corpus: the generator owns the
 * query and this owns the choice. The rule it implements is the demo's own page length (three open cards plus a masked
 * list that keeps going), and the constraint that a page should read as varied employers rather than one company
 * repeated.
 */

/**
 * @param {Array<Record<string, any>>} rows rows as the API returned them, in the sample's fixed id order
 * @param {number} pageSize how many rows this category contributes
 * @returns {{kept: Array<Record<string, any>>, companies: number, secondPass: number}}
 */
export function selectCategoryRows(rows, pageSize) {
  const list = Array.isArray(rows) ? rows : [];
  const seenCompanies = new Set();
  const kept = [];
  const keptIds = new Set();

  // First pass: one row per company, in the window's order.
  for (const row of list) {
    const company = String(row?.company || "").trim();
    if (!row || !row.id || !company) continue;
    const key = company.toLowerCase();
    if (seenCompanies.has(key)) continue;
    seenCompanies.add(key);
    if (kept.length < pageSize) {
      kept.push(row);
      keptIds.add(row.id);
    }
  }

  // Second pass, only when the distinct companies in the window cannot fill a page: take the next rows from companies
  // already represented, marked so the sample still reads as varied rather than padded. A category that reaches the
  // page size on distinct employers takes nothing from this pass.
  let secondPass = 0;
  if (kept.length < pageSize) {
    for (const row of list) {
      if (kept.length >= pageSize) break;
      if (!row || !row.id || keptIds.has(row.id)) continue;
      if (!String(row.company || "").trim()) continue;
      kept.push({ ...row, repeat_company: true });
      keptIds.add(row.id);
      secondPass++;
    }
  }

  return { kept, companies: seenCompanies.size, secondPass };
}
