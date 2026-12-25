/**
 * A preloaded fetch stub for scripts/test-backfill-deadline-summary.ts (row 363).
 *
 * The deadline-summary cell used to branch on whatever `fetched` count the run happened to report, so a networked CI
 * runner only ever exercised the "postings came back" branch and an offline runner only the "nothing was fetched" one:
 * a regression in either branch survived everywhere else. This stub takes the network out of the question. It is
 * loaded with `--require` into the child, before the script captures `globalThis.fetch` as its own `realFetch`, so the
 * script's block-detecting wrapper wraps this stub rather than the real network, and `BACKFILL_CELL_FIXTURE` decides
 * which of the two answers the workable widget endpoint gives:
 *
 *   postings - one real-shaped posting, so the run fetches something and must not call it a failure
 *   empty    - `{ jobs: [] }`, so the run fetched nothing and must say so in its coverage words
 *
 * Everything that is not the workable widget or its robots.txt goes to the real fetch, because the stub database the
 * harness serves over HTTP is reached the same way.
 */
const realFetch = globalThis.fetch;
const FIXTURE = process.env.BACKFILL_CELL_FIXTURE === 'postings' ? 'postings' : 'empty';
const WIDGET = /^https:\/\/apply\.workable\.com\/api\/v1\/widget\/accounts\/([^/?#]+)/;
const ROBOTS = /^https:\/\/apply\.workable\.com\/robots\.txt/;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : String(input && input.url ? input.url : input);
  // The polite layer asks robots.txt before the widget call; a 404 here would be read as "unavailable", which is not a
  // refusal but is still a branch the stub does not need to exercise.
  if (ROBOTS.test(url)) {
    return new Response('User-agent: *\nAllow: /\n', { status: 200, headers: { 'content-type': 'text/plain' } });
  }
  const widget = WIDGET.exec(url);
  if (widget) {
    if (FIXTURE === 'empty') return json({ jobs: [] });
    const slug = widget[1];
    return json({
      jobs: [
        {
          title: 'Warehouse Associate',
          shortcode: 'wb-1',
          city: 'Riga',
          country: 'Latvia',
          countryCode: 'LV',
          department: 'Operations',
          created_at: '2026-12-01T00:00:00Z',
          description: '<p>Pick, pack and dispatch.</p>',
          url: `https://apply.workable.com/${slug}/j/wb-1`,
        },
      ],
    });
  }
  return realFetch(input, init);
};
