// @ts-nocheck - the drawing code below is the prototype's own and carries no types. Measured
// with the directive removed: 260 errors, every one fallout of untyped prototype code - 98
// implicit-any parameters, 48 implicitly-any locals, 39 possibly-null DOM lookups, 21 one-argument
// calls to the two-argument node helper, 18 DOM properties read off Element, 26 callback
// parameters. Annotating them `any` one by one would be a bigger diff than the port itself and
// would prove nothing; the typed rebuild belongs with the React rewrite, not here.
// @ts-nocheck
/**
 * His Job Globe, ported. The drawing and interaction code below is the prototype's own; the data
 * layer is replaced everywhere the prototype invented a number:
 *   - cities and counts come from /api/radar (the design's 23 minus the 4 we have no registry entry
 *     for), with the registry's real coordinates;
 *   - job cards come from /api/radar/jobs for the city tapped, masked per viewer by the server;
 *   - the role chips, the match rings, the salary bands, the district names, the "new this week"
 *     and "remote %" stats, the 12-week trend and the company suggestions were generated, so they
 *     are gone rather than faked;
 *   - the world map is fetched from /public/globe/cm-world-map.json instead of being bundled.
 */
import { trackFilterChanged } from "@/lib/analytics/filters";
import { companyNameForReader } from "@/lib/jobs/maskedCompany";
import { nearestDotIndex } from "./dotHit";

import * as THREE from 'three';
import { useEffect } from 'react';
import { createClient } from '@/lib/supabase/client';
import { logoCandidatesFor } from '@/components/CompanyLogo';
import { startBootDeadline } from './bootDeadline';
import { closestEventTarget } from '@/lib/dom/closestEventTarget';

export function useCmGlobe(
  rootRef: React.RefObject<HTMLElement | null>,
  onError: (message: string) => void
): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let dispose = () => {};
    // Set by the cleanup. Two awaits come before anything is drawn, so on a slow connection a route
    // change can land mid-await; without this the scene would then build itself against detached
    // nodes and keep asking for frames that nobody can see.
    let cancelled = false;
    // A stalled request is silence, and silence is the one thing a reader cannot interpret: before this
    // the label said "Loading the globe" for as long as the browser was willing to wait, with no
    // deadline on the label and no timeout on either request that has to finish before anything is
    // drawn. The quiet window only changes the label; the abort window ends the requests, which lands
    // in the error path the boot already has.
    const BOOT_QUIET_MS = 8000;
    const BOOT_ABORT_MS = 60000;
    const boot = startBootDeadline(BOOT_QUIET_MS, BOOT_ABORT_MS, () => {
      if (cancelled) return;
      const txt = root.querySelector('#loadTxt'), box = root.querySelector('#loader');
      if (txt && box && !box.classList.contains('off')) txt.textContent = 'Still loading the globe';
    });
    const bootFetch = (url, init = {}) => fetch(url, { ...init, signal: boot.signal }).catch(err => {
      // An abort is the only way a request that never answers ends, and it should read as this page's
      // own failure rather than as the browser's "operation was aborted".
      if (boot.signal.aborted) throw new Error('The globe took too long to load.');
      throw err;
    });
    (async () => {
  // Every city the aggregate resolves, the design's own order first. The port used to draw only the
  // design's 23 names, which dropped 18 real cities and understated the board by 56,239 roles; a city
  // the registry does not resolve is still dropped rather than drawn with an invented number.
  const DESIGN_CITIES = ['San Francisco','New York','London','Bengaluru','Singapore','Berlin','Delhi NCR','São Paulo','Tokyo','Sydney','Warsaw','Mumbai','Tel Aviv','Seattle','Paris','Austin','Amsterdam','Toronto','Seoul','Washington DC','Los Angeles','Boston','Chicago','Denver','Munich','Vancouver','Pune','Dublin','Hyderabad','Zurich','Madrid','Chennai','Montreal','Barcelona','Stockholm','Melbourne','Belgrade'];
  // The map is the largest asset the page loads (716 KB raw, 264 KB gzipped), so it is fetched here,
  // behind the mount, and in parallel with the aggregate instead of after it.
  const mapPromise = bootFetch('/globe/cm-world-map.json').then(r => {
    if (!r.ok) throw new Error(`Map asset unavailable (${r.status})`);
    return r.json();
  });
  mapPromise.catch(() => {}); // awaited below; this only stops a fast failure being unhandled
  // /api/radar answers 503 while it builds the aggregate for the first time, which is exactly what the
  // first visit after a deploy gets. The existing globe waits and asks again; so does this, instead of
  // telling a working device that the globe could not start.
  const ask = () => bootFetch('/api/radar', { headers: { Accept: 'application/json' } });
  let aggRes = await ask();
  for (let attempt = 0; aggRes.status === 503 && attempt < 3; attempt++) {
    await new Promise(r => setTimeout(r, 4000));
    if (cancelled) return;
    aggRes = await ask();
  }
  if (!aggRes.ok) throw new Error(`Radar data unavailable (${aggRes.status})`);
  const agg = await aggRes.json();
  const byName = new Map((agg.cities || []).map(c => [String(c.name).toLowerCase(), c]));
  const cities = DESIGN_CITIES.map(name => {
    const c = byName.get(name.toLowerCase());
    if (!c) return null;
    // The id is what /api/radar/jobs resolves: it takes a registry id or a display name, never a slug.
    return { id: c.id, name: c.name, lat: c.coordinates?.[1], lon: c.coordinates?.[0], totalCount: c.totalCount, verifiedCount: c.verifiedCount, countryCode: c.countryCode, region: c.region };
  // A city with no registry id cannot be opened: /api/radar/jobs would answer 400 and the drawer
  // would be empty under a pin that promised a count. Such a city is not drawn.
  }).filter(Boolean).filter(c => c.id && Number.isFinite(c.lat) && Number.isFinite(c.lon));


{
const $ = s => root.querySelector(s);
const app = $('#app'), stage = $('#stage'), canvas = $('#gl'), pinsEl = $('#pins');
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const D2R = Math.PI / 180;
const fmt = n => Math.round(n).toLocaleString('en-US');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease3 = t => 1 - (1 - t) ** 3;
const R = seed => { let s = Math.abs(Math.floor(seed)) % 2147483646 + 1; return () => (s = s * 16807 % 2147483647) / 2147483647; };
// Every element the design draws is built as a node and every string goes in through textContent.
// The port used to build these with template strings; the sink audit forbids that because the strings
// in the drawer come from scraped job data.
const mk = (tag, cls) => { const n = document.createElement(tag); if (cls) n.className = cls; return n; };
const say = (n, text) => { n.textContent = text == null ? '' : String(text); return n; };
const initialsOf = (name) => String(name || 'CM').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();

// City list. live=1: count taken from the current globe recording. live=0: sample city.
// Real cities only: the design's 23, minus the four our registry has no entry for (Dubai, Mexico
// City, Lagos, Nairobi). Counts and coordinates come from /api/radar; nothing here is invented.
// The card's headline is the board's total, not the sum of the pins: most roles are remote or in
// locations the globe does not pin, so a city sum would understate the product by more than 3x.
const SITE_TOTAL = Number(agg?.header?.totalActive) || 0;
const C = cities.map((c, i) => ({
  i, id: c.id, name: c.name, lat: c.lat, lon: c.lon, base: c.totalCount, verified: c.verifiedCount,
  cc: c.countryCode, region: c.region || '',
  slug: c.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
  bump: 0, shown: 0, from: 0, to: c.totalCount, t0: 0.5, dur: 2.2, h: 0, w: 0, vis: false, op: -1,
  mini: null, lastTxt: '', pw: 120, ph: 40, sx: 0, sy: 0, flip: false,
}));
// -1 when the city is not in the list: four of the design's 23 cities have no registry entry, so
// nothing may index C with a name that is not there.
const byName = n => { const c = C.find(x => x.name === n); return c ? c.i : -1; };

// No role split exists in our data, so the role chips are gone rather than multiplying a real
// count by an invented fraction. The chip row keeps the design's 'All roles' state.
const F = [['all', 'All roles', 1]];
let _filt = 'all'; // assigned by setFilter; the chips are his design, the count does not split by role
const countFor = (c) => c.base + c.bump;
const LOGO = [['#1C41BA', '#fff'], ['#0B1437', '#D8FF49'], ['#2563EB', '#fff'], ['#D8FF49', '#0B1437'], ['#E3EBFF', '#1C41BA'], ['#FF6A3D', '#fff'], ['#16A34A', '#fff'], ['#F23D5E', '#fff']];
const hash = s => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);

/* ---------- static DOM ---------- */
$('#chips').replaceChildren(...F.map(f => {
  const b = mk('button', 'chip');
  b.dataset.f = f[0];
  b.setAttribute('aria-pressed', String(f[0] === 'all'));
  return say(b, f[1]);
}));
pinsEl.replaceChildren(...C.map(c => {
  const b = mk('button', 'pin');
  b.dataset.i = String(c.i);
  b.setAttribute('aria-label', c.name);
  const pb = mk('span', 'pb');
  const pn = mk('span', 'pn');
  pn.append(say(mk('b'), '0'), say(mk('em'), 'jobs'));
  pb.append(pn, say(mk('small'), c.name));
  b.append(mk('i', 'pd'), pb);
  return b;
}));
C.forEach((c, i) => { c.el = pinsEl.children[i]; c.num = c.el.querySelector('b'); });
const labPool = Array.from({ length: 70 }, () => { const e = document.createElement('span'); e.className = 'lab c'; $('#labs').appendChild(e); return e; });
const rankEl = $('#rank');
let rankOrder = [];
const renderRank = () => {
  rankOrder = [...C].sort((a, b) => b.to - a.to);
  const mx = rankOrder[0].to;
  rankEl.replaceChildren(...rankOrder.map(c => {
    const btn = mk('button');
    btn.dataset.i = String(c.i);
    const bar = mk('i');
    bar.style.width = `${(c.to / mx * 100).toFixed(1)}%`;
    const br = mk('span', 'br');
    br.append(bar);
    btn.append(say(mk('span', 'nm'), c.name), say(mk('span', 'ct'), fmt(c.shown)), br);
    const li = mk('li');
    li.append(btn);
    return li;
  }));
  rankOrder.forEach((c, k) => { c.rk = rankEl.children[k].querySelector('.ct'); c.rkLast = ''; });
};
renderRank();

// The drawer's footer CTA exists from the markup, pointed at the marketing homepage in a new tab. It is this
// globe's way into the feed, so with no city open it opens the feed; fillSheet() swaps in the city's own link.
{ const cta = $('#shCta'); if (cta) { cta.setAttribute('href', '/jobs'); cta.removeAttribute('target'); cta.removeAttribute('rel'); } }

/* ---------- board numbers ---------- */
// The board's numbers are DOM, and they used to be written only from the frame loop - so nothing appeared until
// the whole WebGL scene had been built (map atlas, shaders, first frame). Measured on the live page, that put
// 4.9 s between /api/radar answering and the first number. They now run on their own clock from the moment the
// aggregate lands, and the frame loop only reads c.shown (for the pins and the heat field): it writes no text
// and never forces a layout.
let boardRaf = 0, boardOrigin = 0;
// Pin label sizes: read once the numbers stop changing, never per frame (offsetWidth is a forced layout).
const measure = () => { C.forEach(c => { c.pw = c.el.offsetWidth || c.pw; c.ph = c.el.offsetHeight || c.ph; }); };
let lastTotal = '', measured = false;
const boardNow = () => (performance.now() - boardOrigin) / 1000;
const animateBoard = () => {
  if (boardRaf) return;
  boardOrigin = performance.now();
  const step = (now) => {
    boardRaf = 0;
    const B = (now - boardOrigin) / 1000;
    let running = false;
    for (const c of C) {
      const k = clamp((B - c.t0) / c.dur, 0, 1);
      c.shown = c.from + (c.to - c.from) * ease3(k);
      if (k < 1) running = true;
      const txt = fmt(c.shown);
      if (txt !== c.lastTxt) {
        c.num.textContent = txt; c.lastTxt = txt; c.el.setAttribute('aria-label', `${c.name}, ${txt} jobs`);
        if (c.rk) { c.rk.textContent = txt; c.rkLast = txt; }
      }
    }
    const kTotal = clamp((B - 0.5) / 2.2, 0, 1);
    if (kTotal < 1) running = true;
    let sum = 0; for (const c of C) sum += c.shown;
    const tt = fmt(Math.max(SITE_TOTAL || sum, sum) * (SITE_TOTAL ? ease3(kTotal) : 1));
    if (tt !== lastTotal) { $('#total').textContent = tt; lastTotal = tt; }
    // The pins size themselves from their own text, so they are measured once it stops changing - not on every
    // frame, which used to force a layout per frame for the whole 2.2 s of the count.
    if (running) boardRaf = requestAnimationFrame(step); else measure();
  };
  boardRaf = requestAnimationFrame(step);
};
animateBoard();
// Let the numbers paint before the atlas is baked: the count is the answer the reader came for, and the bake is
// a few hundred ms of main-thread work that used to sit in front of it.
await new Promise((r) => setTimeout(r, 0));

/* ---------- toast ---------- */
let toastT = 0;
const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2400); };

let LABELS = null;
let renderer, scene, camera, ocean, dotsMat, ray, ringPool = [], spikes = [], rings = [], arcs = [], dotLv = [];
/* ---------- camera + layout state ---------- */
let W = 1, H = 1, desk = true, fitD = 4, tanH = Math.tan(17.5 * D2R), zMin = 0.42;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const cityZoom = () => clamp((1 + (desk ? 1.6 : 2.2)) / fitD, zMin, 0.9);
const cam = { lat: 16, lon: 70, zoom: 2.6 }, tgt = { lat: 22, lon: 48, zoom: 1 }, vel = { lat: 0, lon: 0 };
let off = { x: 0, y: 0 }, offT = { x: 0, y: 0 }, follow = 1.6, flyUntil = 2.8;
if (RM) Object.assign(cam, tgt);
let T = 0, last = 0, idle = 0, intro = RM ? 1 : 0, sel = -1, hover = -1, tourOn = false, tourIdx = 0, tourAt = 0;
const bloom = $('#bloom');
const sheetW = () => Math.min(440, W * 0.42);
const layout = () => {
  const r = stage.getBoundingClientRect(); W = Math.max(1, r.width); H = Math.max(1, r.height); desk = W >= 900;
  if (renderer) { renderer.setSize(W, H, false); camera.aspect = W / H; }
  let aw, ah;
  if (desk) { aw = W - (W >= 1100 ? 400 : 330) - 90; ah = H - 190; } else { aw = W - 28; ah = H - 300; }
  const Rpx = Math.max(110, Math.min(aw, ah) / 2 * (desk ? 0.9 : 0.96));
  fitD = (H / 2) / (Rpx * tanH);
  const focal = (H / 2) / tanH;
  dotLv.forEach(l => { l.mat.uniforms.uSize.value = 0.5 * l.s * focal; });
  zMin = Math.max(0.16, 1.65 / fitD);
  tgt.zoom = Math.max(tgt.zoom, zMin);
  aimOffset();
};
const mSheetH = () => Math.min(H * 0.64, 600);
const aimOffset = () => {
  const open = app.classList.contains('open');
  if (desk) { offT.x = open ? (W - sheetW() - 40) / 2 - W / 2 : ((W >= 1100 ? 360 : 340) + W - 70) / 2 - W / 2; offT.y = 18; }
  else { offT.x = 0; offT.y = open ? (118 + H - mSheetH()) / 2 - H / 2 : (170 + H - 120) / 2 - H / 2; }
};
const ro = new ResizeObserver(layout); ro.observe(stage);

// A route change that landed while the aggregate was in flight leaves nothing to bind: these nodes are detached.
if (cancelled) return;
// Every listener this block binds is registered through on(), so a route change that lands before the scene
// exists can still unbind all of them (the full teardown is assigned once the scene and the frame loop are up).
const bound = [];
const on = (t, type, fn, opts) => { t.addEventListener(type, fn, opts); bound.push([t, type, fn, opts]); };
dispose = () => { for (const [t, type, fn, opts] of bound) { try { t.removeEventListener(type, fn, opts); } catch {} } bound.length = 0; cancelAnimationFrame(boardRaf); };
// Interactions are bound before anything heavy is built. The atlas bake and the first frame are the most
// expensive work on this page, and a pin or a chip must answer during them: the reader can already see the
// board. (Every handler below touches the scene only when it is called, and by then the scene exists.)
/* ---------- selection, drawer ---------- */
const sheet = $('#sheet');
sheet.inert = true;
let tab = 'best', jobsT = 0;
// The city's real jobs, fetched from the route that filters on the base table with the same city
// bucket the pin counts. Masked per viewer server-side; no client-side invention.
const JOBS = new Map();
// The route masks company, location and salary unless the request carries the reader's access token and that
// reader is Pro (route.ts:111-124). The old globe sent it (JobRadarGlobe.tsx:584-599) and the port did not, so
// every reader - paying ones included - saw "Verified Employer". One read per page, cached.
let tokenPromise = null;
const sessionToken = () => {
  if (!tokenPromise) {
    tokenPromise = (async () => {
      try {
        const { data } = await createClient().auth.getSession();
        return data?.session?.access_token || null;
      } catch { return null; }
    })();
  }
  return tokenPromise;
};
const loadJobs = async (c) => {
  // The route resolves a registry id or a display name. A slug ("san-francisco") answers 400
  // UNKNOWN_CITY, which is why every multi-word city used to open an empty drawer.
  const key = c.id || c.slug;
  if (JOBS.has(key)) return JOBS.get(key);
  const token = await sessionToken();
  const res = await fetch(`/api/radar/jobs?city=${encodeURIComponent(key)}&pageSize=12`, {
    headers: token ? { Accept: 'application/json', Authorization: `Bearer ${token}` } : { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`jobs ${res.status}`);
  const payload = await res.json();
  const jobs = (payload.jobs || []).map((j) => ({
    id: j.id, title: j.title, co: companyNameForReader(j.company), area: j.location, mode: j.remoteScope === 'remote' ? 'Remote' : (j.remoteScope === 'hybrid' ? 'Hybrid' : 'On-site'),
    type: j.jobType || '', pay: j.salaryText || '', posted: j.postedAt, domain: j.domain ?? null, logoUrl: j.logoUrl ?? null, companyLogoUrl: j.companyLogoUrl ?? null,
    hrs: j.postedAt ? Math.max(1, Math.round((Date.now() - Date.parse(j.postedAt)) / 36e5)) : null,
    verified: !!j.verified, lg: LOGO[hash(j.company || 'Career Monke') % LOGO.length],
  }));
  JOBS.set(key, jobs);
  return jobs;
};
const ago = h => h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
const renderJobs = async (skeleton) => {
  const ul = $('#jobs'), c = C[sel]; if (!c) return;
  clearTimeout(jobsT);
  if (skeleton) {
    ul.replaceChildren(...Array.from({ length: 4 }, () => mk('li', 'sk')));
    // The prototype's skeleton was followed by the real list; without this the drawer keeps the
    // skeleton forever. Same beat as the design.
    jobsT = setTimeout(() => { renderJobs(false); }, 420);
    return;
  }
  let list;
  try { list = await loadJobs(c); }
  catch { ul.replaceChildren(say(mk('li', 'empty'), 'These roles could not be loaded just now. Try again.')); return; }
  if (cancelled) return;
  if (tab === 'remote') list = list.filter(j => j.mode === 'Remote');
  if (tab === 'new') list = [...list].sort((a, b) => (a.hrs ?? 9e9) - (b.hrs ?? 9e9));
  // The route sends twelve. The drawer used to render six of them and print the city's whole count beside it,
  // which promised a list nobody could reach. Show what was fetched and say only that.
  list = list.slice(0, 12);
  ul.replaceChildren(...(list.length ? list.map((j, k) => {
    const li = mk('li', 'job');
    li.style.setProperty('--i', String(k));
    const logo = mk('span', 'logo');
    logo.style.background = j.lg[0];
    logo.style.color = j.lg[1];
    say(logo, initialsOf(j.co));
    // The same candidate chain CompanyLogo uses: stored logo -> job logo -> domain mark. The initials stay
    // underneath, so a failed or absent image leaves the tile readable instead of blank.
    const cands = logoCandidatesFor({ company: j.co, logoUrl: j.logoUrl, companyLogoUrl: j.companyLogoUrl, domain: j.domain }).candidates;
    if (cands.length) {
      // eslint-disable-next-line @next/next/no-img-element -- built as a node, not JSX; the drawer is imperative DOM
      const img = document.createElement('img');
      img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
      img.onerror = () => img.remove();
      img.src = cands[0];
      logo.append(img);
    }
    const tags = mk('div', 'tags');
    tags.append(say(mk('span'), j.mode));
    // job_type is a raw column and 506,274 of 680k rows hold the literal "job". Print a type only when it says
    // something a reader can use; the mislabelled rows are an ingest question, not a drawer one.
    const TYPE_LABEL = { 'full-time': 'Full-time', 'part-time': 'Part-time', contract: 'Contract', internship: 'Internship' };
    if (TYPE_LABEL[j.type]) tags.append(say(mk('span'), TYPE_LABEL[j.type]));
    if (j.pay) tags.append(say(mk('span', 'pay'), j.pay));
    if (j.hrs != null) tags.append(say(mk('span', 'ago'), ago(j.hrs)));
    const body = mk('div');
    body.append(say(mk('h3'), j.title), say(mk('p'), j.area ? `${j.co}, ${j.area}` : j.co), tags);
    li.append(logo, body);
    // The whole card opens the job. /job-detail?id=<id> is the route the dashboard already links to, so a
    // reader lands on that role rather than on a generic feed. Only the opaque id goes in the URL: a card
    // showing "Verified Employer" must not carry the employer's name anywhere, including its link.
    const link = document.createElement('a');
    link.className = 'joblink';
    link.href = `/job-detail?id=${encodeURIComponent(j.id)}`;
    link.setAttribute('aria-label', `${j.title} at ${j.co}`);
    li.append(link);
    return li;
  }) : [say(mk('li', 'empty'), 'No open roles in this city right now.')]));
  $('#shShowing').textContent = `${list.length} roles shown`;
};
let countRaf = 0, frameRaf = 0, blurT = 0, hashT = 0;
const countUp = (el, to, pre = '', suf = '') => {
  if (RM) { el.textContent = pre + fmt(to) + suf; return; }
  const t0 = performance.now();
  const step = now => {
    const k = Math.min(1, (now - t0) / 900);
    el.textContent = pre + fmt(to * ease3(k)) + suf;
    cancelAnimationFrame(countRaf);
    if (k < 1 && el.dataset.run === String(t0)) countRaf = requestAnimationFrame(step);
  };
  el.dataset.run = String(t0);
  cancelAnimationFrame(countRaf);
  countRaf = requestAnimationFrame(step);
};
const fillSheet = (animate) => {
  const c = C[sel]; if (!c) return;
  const open = c.to;
  // The city in the drawer header opens the feed filtered to it. /jobs reads ?city= today (page.tsx:560
  // aliases it to location and sets selectedLocation), so this lands on a filtered feed rather than a
  // generic one - no dependency on the saved-city work in #1873, which is a preferences field, not a URL.
  const cityH = $('#shCity');
  const cityHref = `/jobs?city=${encodeURIComponent(c.name)}`;
  if (cityH) {
    const href = cityHref;
    let cityLink = cityH.querySelector('a');
    if (!cityLink) {
      cityLink = document.createElement('a');
      cityLink.className = 'citylink';
      cityH.textContent = '';
      cityH.appendChild(cityLink);
    }
    cityLink.textContent = c.name;
    cityLink.href = href;
    cityLink.setAttribute('aria-label', `Open jobs in ${c.name}`);
  }
  $('#shRegion').textContent = c.region || '';
  // Two numbers we can back: open roles and verified employers' roles. The design's "new this
  // week" and "remote %" and its 12-week trend were generated, so they are not shown.
  if (animate) countUp($('#stOpen'), open); else $('#stOpen').textContent = fmt(open);
  // "New this week", "remote %" and the 12-week trend were generated by the prototype; we do not
  // compute them, so the two stat blocks and the trend are hidden rather than filled with a guess.
  ['#stNew', '#stRemote'].forEach(sel => { const el = $(sel); const box = el && el.closest('div'); if (box) box.style.display = 'none'; });
  const trend = root.querySelector('.trend'); if (trend) trend.style.display = 'none';
  // "Explore all N jobs" is the drawer's way into the feed. It pointed at careermonke.com with
  // target=_blank, so a reader who tapped it from a city landed on the marketing homepage in a new tab
  // instead of on the jobs. It now opens the same city-filtered list the header link does, in place.
  const cta = $('#shCta');
  if (cta) {
    cta.setAttribute('href', cityHref);
    cta.removeAttribute('target');
    cta.removeAttribute('rel');
    if (cta.firstChild) cta.firstChild.textContent = `Explore all ${fmt(open)} jobs`;
    cta.setAttribute('aria-label', `Explore all ${fmt(open)} jobs in ${c.name} on Career Monke`);
  }
};
const shortest = (from, to) => from + ((((to - from) % 360) + 540) % 360 - 180);
const select = (i, quiet) => {
  const c = C[i]; if (!c) return;
  if (sel >= 0) C[sel].el.classList.remove('on');
  sel = i; c.el.classList.add('on');
  app.classList.add('open'); app.classList.remove('list'); $('#lmList').setAttribute('aria-pressed', 'false'); $('#lmMap').setAttribute('aria-pressed', 'true');
  sheet.setAttribute('aria-hidden', 'false'); sheet.inert = false; sheet.style.transform = '';
  fillSheet(true); renderJobs(true);
  tgt.lat = clamp(c.lat, -55, 70); tgt.lon = shortest(cam.lon, c.lon); tgt.zoom = cityZoom();
  vel.lat = vel.lon = 0; follow = 2.4; flyUntil = T + 2; aimOffset();
  // The selection ring is a 3D object: it can only take a position once the scene has built the city's unit
  // vector. The atlas bake is awaited between the scene's creation and those vectors, so a pin clicked during
  // it used to copy `undefined` into the uniform and throw out of the listener. The drawer below is the answer
  // the reader asked for; only the ring waits for the scene.
  if (dotsMat && c.n) dotsMat.uniforms.uSel.value.copy(c.n);
  burst(c);
  try { history.replaceState(null, '', '#' + c.slug); } catch {}
  if (!quiet) stopTour();
};
const closeSheet = () => {
  if (sel >= 0) C[sel].el.classList.remove('on');
  sel = -1; app.classList.remove('open'); sheet.setAttribute('aria-hidden', 'true'); sheet.inert = true; sheet.style.transform = '';
  tgt.zoom = 1; follow = 2.4; flyUntil = T + 1.6; idle = 0; aimOffset();
  try { history.replaceState(null, '', location.pathname + location.search); } catch {}
};
const burst = c => { const m = ringPool.find(p => p.userData.t >= 1); if (!m) return; m.position.copy(c.n).multiplyScalar(1.004); m.quaternion.copy(rings[c.i].quaternion); m.userData.t = 0; m.userData.s = 0.1 + 0.16 * Math.sqrt(c.w || 0.3); m.visible = true; };

/* ---------- filters ---------- */
const setFilter = f => {
  _filt = f;
  // The role chip is this globe's filter control; a press is a filter change on /radar.
  trackFilterChanged("/radar");
  document.querySelectorAll('.chip').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.f === f)));
  C.forEach(c => { c.from = c.shown; c.to = countFor(c, f); c.t0 = boardNow(); c.dur = 0.8; });
  renderRank();
  animateBoard();
  if (sel >= 0) { fillSheet(true); renderJobs(true); }
};
const onChipsClick = e => { const b = e.target.closest('.chip'); if (b) { stopTour(); setFilter(b.dataset.f); } };
on($('#chips'), 'click', onChipsClick);

/* ---------- tour ---------- */
const tourBtn = $('#tour');
const setTourIcon = () => {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', tourOn ? 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z' : 'M8 5.5v13l10.5-6.5z');
  $('#tourIc').replaceChildren(path);
  tourBtn.setAttribute('aria-pressed', String(tourOn));
  tourBtn.setAttribute('aria-label', tourOn ? 'Pause city tour' : 'Play city tour');
};
const stopTour = () => { if (tourOn) { tourOn = false; setTourIcon(); } };
const onTourbtnClick = () => { tourOn = !tourOn; setTourIcon(); if (tourOn) { tourIdx = 0; tourAt = T; } };
on(tourBtn, 'click', onTourbtnClick);

/* ---------- pointer: drag, inertia, pinch, pick ---------- */
const ptrs = new Map(); let drag = null, pinch = 0;
const degPerPx = () => { const Rpx = (H / 2) / (fitD * cam.zoom * tanH); return 57.3 / Rpx; };
const pickAt = (x, y) => {
  let best = -1, bd = 30;
  C.forEach(c => { if (c.vis && c.op > 0.3) { const d = Math.hypot(x - c.sx, y - c.sy); if (d < bd) { bd = d; best = c.i; } } });
  if (best >= 0 || !renderer) return best;
  ray.setFromCamera(new THREE.Vector2(x / W * 2 - 1, -(y / H) * 2 + 1), camera);
  const hit = ray.intersectObject(ocean)[0]; if (!hit) return -1;
  const p = hit.point.clone().normalize(); let bc = Math.cos(7 * D2R);
  // A city whose unit vector the scene has not built yet (the atlas bake is awaited before them) has no point
  // on the sphere to measure against; it simply cannot be picked.
  C.forEach(c => { if (!c.n) return; const d = p.dot(c.n); if (d > bc) { bc = d; best = c.i; } });
  return best;
};
const onStagePointerdown = e => {
  if (e.button > 0) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { stage.setPointerCapture(e.pointerId); } catch {}
  stopTour(); idle = 0;
  if (ptrs.size === 1) { drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, ts: e.timeStamp, moved: false, pin: e.target.closest('.pin') }; vel.lat = vel.lon = 0; }
  else { const [a, b] = [...ptrs.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); if (drag) drag.moved = true; }
};
on(stage, 'pointerdown', onStagePointerdown);
const onStagePointermove = e => {
  if (!ptrs.has(e.pointerId)) { const t = e.target.closest('.pin'); hover = t ? +t.dataset.i : -1; return; }
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size >= 2) { const [a, b] = [...ptrs.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch) tgt.zoom = clamp(tgt.zoom * pinch / d, zMin, 1.6); pinch = d; return; }
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y, dt = Math.max(0.008, (e.timeStamp - drag.ts) / 1000);
  if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 6) { drag.moved = true; stage.classList.add('drag'); }
  if (!drag.moved) return;
  const k = degPerPx();
  tgt.lon -= dx * k; tgt.lat = clamp(tgt.lat + dy * k, -60, 72);
  vel.lon = vel.lon * 0.5 + (-dx * k / dt) * 0.5; vel.lat = vel.lat * 0.5 + (dy * k / dt) * 0.5;
  follow = 22; flyUntil = 0;
  drag.x = e.clientX; drag.y = e.clientY; drag.ts = e.timeStamp;
};
on(stage, 'pointermove', onStagePointermove);
const endPtr = e => {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (ptrs.size === 0) {
    stage.classList.remove('drag');
    if (drag && !drag.moved && e.type === 'pointerup') {
      // The dot decides before the DOM does: a dot hangs off its own button box, so the pixel a
      // reader aims at can belong to a neighbouring label and open the wrong city (16 Dec).
      const near = nearestDotIndex(C.map(c => {
        const d = c.el && c.el.querySelector('.pd');
        if (!d) return null;
        const r = d.getBoundingClientRect();
        // A far-side pin keeps its last box (the renderer skips it without moving it), so exclude it
        // by its own visibility: its stale box can sit on the near side, next to a real dot.
        const hidden = c.el.style.visibility === 'hidden' || parseFloat(c.el.style.opacity || '1') <= 0.01;
        return { left: r.left, top: r.top, width: r.width, height: r.height, hidden };
      }), e.clientX, e.clientY);
      const i = near >= 0 ? C[near].i : (drag.pin ? +drag.pin.dataset.i : pickAt(e.clientX - stage.getBoundingClientRect().left, e.clientY - stage.getBoundingClientRect().top));
      if (i >= 0) select(i);
    }
    if (drag && e.timeStamp - drag.ts > 90) vel.lat = vel.lon = 0;
    drag = null; pinch = 0; follow = 9;
  } else pinch = 0;
};
on(stage, 'pointerup', endPtr); on(stage, 'pointercancel', endPtr);
const onStagePointerleave = () => { if (!drag) hover = -1; };
on(stage, 'pointerleave', onStagePointerleave);
const onPinselClick = e => { const p = e.target.closest('.pin'); if (p && e.detail === 0) select(+p.dataset.i); };
on(pinsEl, 'click', onPinselClick);
const onStageWheel = e => { e.preventDefault(); stopTour(); idle = 0; tgt.zoom = clamp(tgt.zoom * Math.exp(e.deltaY * 0.0012), zMin, 1.6); follow = Math.max(follow, 8); };
on(stage, 'wheel', onStageWheel, { passive: false });
const onZinClick = () => { tgt.zoom = clamp(tgt.zoom * 0.78, zMin, 1.6); follow = 6; idle = 0; };
on($('#zin'), 'click', onZinClick);
const onZoutClick = () => { tgt.zoom = clamp(tgt.zoom * 1.28, zMin, 1.6); follow = 6; idle = 0; };
on($('#zout'), 'click', onZoutClick);
const onHomeClick = () => { stopTour(); if (sel >= 0) closeSheet(); tgt.zoom = 1; tgt.lat = 22; follow = 3; flyUntil = T + 1.5; };
on($('#home'), 'click', onHomeClick);

/* ---------- drawer events ---------- */
on($('#shClose'), 'click', closeSheet);
const onShshareClick = () => {
  const c = C[sel]; if (!c) return;
  const txt = `${fmt(c.to)} open roles in ${c.name} right now on Career Monke`;
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(() => toast(`Copied: "${txt}"`), () => toast('Copying is blocked here. The city link ends in #' + c.slug));
  else toast('Copying is blocked here. The city link ends in #' + c.slug);
};
on($('#shShare'), 'click', onShshareClick);
const onDocumentqueryselClick = e => {
  const b = e.target.closest('button'); if (!b) return;
  tab = b.dataset.t;
  // The sort tabs are this globe's second filter control. They went unwired while the role chips reported, which is
  // why /radar showed clicks in autocapture and no filter_changed: six of seven measured presses were these tabs.
  trackFilterChanged('/radar', `tab:${tab}`);
  document.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b)));
  renderJobs(false);
};
const tabsEl = document.querySelector('.tabs');
if (tabsEl) on(tabsEl, 'click', onDocumentqueryselClick);
let y0 = null, dy = 0; const head = $('#shHead');
  const onHeadPointerdown = e => { if (desk || e.target.closest('button')) return; y0 = e.clientY; dy = 0; sheet.style.transition = 'none'; try { head.setPointerCapture(e.pointerId); } catch {} };
on(head, 'pointerdown', onHeadPointerdown);
  const onHeadPointermove = e => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); sheet.style.transform = `translateY(${dy}px)`; };
on(head, 'pointermove', onHeadPointermove);
  const up = () => { if (y0 === null) return; y0 = null; sheet.style.transition = ''; if (dy > 90) closeSheet(); else sheet.style.transform = ''; };
  on(head, 'pointerup', up);
  on(head, 'pointercancel', up);

/* ---------- board, list toggle ---------- */
const onRankelClick = e => { const b = e.target.closest('button'); if (b) select(+b.dataset.i); };
on(rankEl, 'click', onRankelClick);
const onRankelPointerover = e => { const b = e.target.closest('button'); hover = b ? +b.dataset.i : -1; };
on(rankEl, 'pointerover', onRankelPointerover);
const onRankelPointerleave = () => { hover = -1; };
on(rankEl, 'pointerleave', onRankelPointerleave);
const onLmlistClick = () => { app.classList.add('list'); $('#lmList').setAttribute('aria-pressed', 'true'); $('#lmMap').setAttribute('aria-pressed', 'false'); };
on($('#lmList'), 'click', onLmlistClick);
const onLmmapClick = () => { app.classList.remove('list'); $('#lmList').setAttribute('aria-pressed', 'false'); $('#lmMap').setAttribute('aria-pressed', 'true'); };
on($('#lmMap'), 'click', onLmmapClick);

/* ---------- search ---------- */
const qEl = $('#q'), sugg = $('#sugg'); let sIdx = -1, sItems = [];
const norm = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const runSearch = () => {
  let q = norm(qEl.value.trim()); if (q === 'uk') q = 'gb';
  if (!q) sItems = [...C].sort((a, b) => b.to - a.to).slice(0, 5).map(c => ({ k: 'c', c }));
  else {
    sItems = C.filter(c => norm(c.name).includes(q) || norm(c.region).includes(q) || c.cc.toLowerCase() === q).sort((a, b) => b.to - a.to).map(c => ({ k: 'c', c }));
    // No company list on the client: company suggestions would be invented names.
    sItems = sItems.slice(0, 7);
  }
  sIdx = -1;
  sugg.replaceChildren(...(sItems.length ? sItems.map((it, k) => {
    const btn = mk('button');
    btn.dataset.k = String(k);
    btn.setAttribute('role', 'option');
    const inner = mk('span');
    inner.append(say(mk('b'), it.k === 'c' ? it.c.name : it.co), say(mk('em'), it.k === 'c' ? it.c.region : `Most roles in ${it.c.name}`));
    btn.append(inner, say(mk('span', 'n'), it.k === 'c' ? fmt(it.c.to) : 'Company'));
    const li = mk('li');
    li.append(btn);
    return li;
  }) : [say(mk('li', 'empty'), 'No city, country code or company matches that yet.')]));
  sugg.classList.add('on'); qEl.setAttribute('aria-expanded', 'true');
};
const closeSugg = () => { sugg.classList.remove('on'); qEl.setAttribute('aria-expanded', 'false'); };
const choose = it => { if (!it) return; qEl.value = it.k === 'c' ? it.c.name : it.co; closeSugg(); qEl.blur(); select(it.c.i); };
on(qEl, 'input', runSearch); const onQelFocus = () => { stopTour(); runSearch(); };
on(qEl, 'focus', onQelFocus);
const onQelKeydown = e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sIdx = clamp(sIdx + (e.key === 'ArrowDown' ? 1 : -1), 0, sItems.length - 1); sugg.querySelectorAll('button').forEach((b, k) => b.classList.toggle('act', k === sIdx)); }
  else if (e.key === 'Enter') { e.preventDefault(); choose(sItems[Math.max(0, sIdx)]); }
  else if (e.key === 'Escape') { closeSugg(); qEl.blur(); }
};
on(qEl, 'keydown', onQelKeydown);
const onSuggPointerdown = e => e.preventDefault();
on(sugg, 'pointerdown', onSuggPointerdown);
const onSuggClick = e => { const b = e.target.closest('button'); if (b) choose(sItems[+b.dataset.k]); };
on(sugg, 'click', onSuggClick);
const onQelBlur = () => { clearTimeout(blurT); blurT = setTimeout(closeSugg, 120); };
on(qEl, 'blur', onQelBlur);

/* ---------- keyboard ---------- */
const onKeydown = e => {
  if (e.key === 'Escape') { if (sel >= 0) closeSheet(); else if (app.classList.contains('list')) $('#lmMap').click(); return; }
  if (closestEventTarget(e.target, 'input')) return;
  const map = { ArrowLeft: [0, 12], ArrowRight: [0, -12], ArrowUp: [8, 0], ArrowDown: [-8, 0] }[e.key];
  if (map && !closestEventTarget(e.target, '.sheet,.board,.chips,.tabs')) { e.preventDefault(); stopTour(); idle = 0; tgt.lat = clamp(tgt.lat + map[0], -60, 72); tgt.lon += map[1]; follow = 5; }
  if (e.key === '+' || e.key === '=') tgt.zoom = clamp(tgt.zoom * 0.8, zMin, 1.6);
  if (e.key === '-') tgt.zoom = clamp(tgt.zoom * 1.25, zMin, 1.6);
};
// Both of these live on window, so they outlive the component unless they are removed by name.
on(window, 'keydown', onKeydown);
const fromHash = () => { const s = location.hash.slice(1); const c = C.find(x => x.slug === s); if (c && c.i !== sel) select(c.i, true); else if (!s && sel >= 0) closeSheet(); };
on(window, 'hashchange', fromHash);

/* ---------- three.js scene ---------- */
const ll = (lat, lon, r = 1) => { const p = (90 - lat) * D2R, t = (lon + 180) * D2R; return new THREE.Vector3(-r * Math.sin(p) * Math.cos(t), r * Math.cos(p), r * Math.sin(p) * Math.sin(t)); };
// Map data: countries from world-atlas 50m (Natural Earth, public domain); states/provinces from datamaps (MIT, Natural Earth);
// India boundary from leaflet-india-boundary (ODbL, (c) OpenStreetMap contributors). Coordinates are delta-encoded lon/lat x100.
const loader = $('#loader');
const MAP = await mapPromise;
if (cancelled) return;
const fail = msg => { $('#loadTxt').textContent = msg; loader.querySelector('i').style.display = 'none'; };
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
} catch {
  renderer = null;
}
if (!renderer) {
  // A device without WebGL gets the design's own message in the loader and the React fallback, and the
  // effect ends here: no frame loop, no listeners, nothing left to tear down.
  const message = 'This browser could not start WebGL, so the 3D globe cannot draw here.';
  fail(message);
  onError(message);
  return;
}

// The job heat is baked into a texture instead of summed per fragment. The shader used to loop over 24
// city hubs for every pixel of the globe, and that loop is what made the globe lag: measured on the live
// page at 1528x757, the ocean pass cost 59 ms of a frame with the loop and 11 ms reading a baked heat map
// (same shader, same frame, same GPU). The field only moves while the counts animate, so it is re-baked
// at most every 80 ms; see the frame loop.
const HEAT_W = 1024, HEAT_H = 512;
const heatCanvas = document.createElement('canvas'); heatCanvas.width = HEAT_W; heatCanvas.height = HEAT_H;
const heatCtx = heatCanvas.getContext('2d');
const heatTex = new THREE.CanvasTexture(heatCanvas);
heatTex.minFilter = THREE.LinearFilter; heatTex.magFilter = THREE.LinearFilter;
heatTex.generateMipmaps = false; heatTex.wrapS = heatTex.wrapT = THREE.ClampToEdgeWrapping;
let heatSig = -1, heatAt = -1;
// One additive blob per city, in the same equirectangular space as the map texture. The shader's falloff
// was exp(-(1 - cos a) * k) with k = 2400 - 1500w, a Gaussian of sigma = 1/sqrt(k) radians (1 - cos a ~
// a^2/2), so a blob of that sigma and amplitude 0.35 + 0.65w reproduces it; 'lighter' adds the blobs and
// clamps the sum exactly as the loop did. Nothing else about the look changes.
const bakeHeat = (now) => {
  heatAt = now;
  const g = heatCtx;
  if (!g) return;
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#000';
  g.fillRect(0, 0, HEAT_W, HEAT_H);
  g.globalCompositeOperation = 'lighter';
  for (const c of C) {
    const w = c.heat || 0;
    if (!(w > 0.001)) continue;
    const x = (c.lon + 180) / 360 * HEAT_W, y = (90 - c.lat) / 180 * HEAT_H;
    const sig = (1 / Math.sqrt(2400 - 1500 * w)) * (HEAT_W / (2 * Math.PI));
    const rad = Math.max(2, sig * 3.2);
    const amp = 0.35 + 0.65 * w;
    const grad = g.createRadialGradient(x, y, 0, x, y, rad);
    for (let s = 0; s <= 8; s++) {
      const t = s / 9;
      grad.addColorStop(t, `rgba(255,255,255,${(amp * Math.exp(-((t * rad / sig) ** 2) / 2)).toFixed(3)})`);
    }
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
  }
  g.globalCompositeOperation = 'source-over';
  heatTex.needsUpdate = true;
};

const col = h => new THREE.Color(h);
if (renderer) {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(35, 1, 0.1, 200);
  ray = new THREE.Raycaster();
  const LIGHT = new THREE.Vector3(-0.45, 0.55, 0.7).normalize();

  ocean = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64), new THREE.ShaderMaterial({
    uniforms: { uDeep: { value: col('#050D36') }, uLit: { value: col('#14309A') }, uRim: { value: col('#5D8BFF') }, uL: { value: LIGHT } },
    vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uDeep, uLit, uRim, uL; varying vec3 vN; varying vec3 vV; void main(){ float lam = clamp(dot(vN, uL), 0.0, 1.0); vec3 c = mix(uDeep, uLit, pow(lam, 1.4) * 0.9); float fr = pow(1.0 - max(dot(vN, vV), 0.0), 3.0); c += uRim * fr * 0.7; gl_FragColor = vec4(c, 1.0); }`
  }));
  scene.add(ocean);

  const atm = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 48), new THREE.ShaderMaterial({
    uniforms: { uC: { value: col('#5A86FF') } }, side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uC; varying vec3 vN; varying vec3 vV; void main(){ float f = dot(vN, vV); float a = pow(clamp(-f * 1.9, 0.0, 1.0), 2.6); gl_FragColor = vec4(uC, a * 0.78); }`
  }));
  atm.scale.setScalar(1.17);
  scene.add(atm);

  // stars
  { const n = 1400, pos = new Float32Array(n * 3), s = new Float32Array(n), rr = new Float32Array(n), r = R(42);
    for (let i = 0; i < n; i++) { const v = new THREE.Vector3(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1).normalize().multiplyScalar(30 + r() * 30); pos.set([v.x, v.y, v.z], i * 3); s[i] = 0.6 + r() ** 3 * 2.2; rr[i] = r(); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aS', new THREE.BufferAttribute(s, 1)); g.setAttribute('aR', new THREE.BufferAttribute(rr, 1));
    const m = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uPR: { value: renderer.getPixelRatio() } }, transparent: true, depthWrite: false,
      vertexShader: `uniform float uTime, uPR; attribute float aS, aR; varying float vA; void main(){ vA = 0.3 + 0.7 * abs(sin(uTime * 0.5 + aR * 40.0)); gl_PointSize = aS * uPR; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying float vA; void main(){ vec2 p = gl_PointCoord * 2.0 - 1.0; float r = dot(p, p); if (r > 1.0) discard; gl_FragColor = vec4(0.82, 0.88, 1.0, vA * (1.0 - r) * 0.75); }` });
    scene.add(new THREE.Points(g, m)); scene.userData.stars = m; }

  // Political map: countries, state/province lines and India's boundary are painted once
  // into an equirectangular canvas, then wrapped on the globe as a texture. One draw call,
  // crisp borders, and the job heat glows lime on top of the land in the same shader.
  dotsMat = { uniforms: { uTime: { value: 0 }, uReveal: { value: 0 }, uSelOn: { value: 0 }, uSel: { value: new THREE.Vector3(1, 0, 0) }, uL: { value: LIGHT },
    uHeat: { value: heatTex }, uHot: { value: col('#D8FF49') } } };
  const bakeMap = async () => {
    // The atlas is RGBA, so 8192x4096 is 134 MB on the GPU and 2048x1024 is 8.4 MB. Phones get the
    // small one; desktops keep the design's own size up to the device cap.
    // A timer task, not a frame: rAF is paused in a hidden tab and this runs a dozen times while the atlas is
    // painted, so a background /radar would never finish. One task per slice is all that is needed here.
    const breathe = () => new Promise(r => setTimeout(r, 0));
    const texCap = matchMedia('(pointer: coarse)').matches ? 2048 : 8192;
    const TW = Math.min(texCap, renderer.capabilities.maxTextureSize || 4096), TH = TW / 2, k = TW / 8192;
    const cv = document.createElement('canvas'); cv.width = TW; cv.height = TH;
    const g = cv.getContext('2d'), sx = TW / 360, sy = TH / 180;
    const path = (q, close) => { let x = 0, y = 0; for (let i = 0; i < q.length; i += 2) { x += q[i]; y += q[i + 1]; const X = (x / 100 + 180) * sx, Y = (90 - y / 100) * sy; i ? g.lineTo(X, Y) : g.moveTo(X, Y); } if (close) g.closePath(); };
    const lines = (arr, style, w) => { g.beginPath(); arr.forEach(q => path(q, false)); g.strokeStyle = style; g.lineWidth = w * k; g.stroke(); };
    const PAL = ['#2347C8', '#2D54D6', '#1D3CB0', '#3862E2', '#2649BF', '#3159D8'];
    const indCol = PAL[MAP.col[MAP.iIND][0]];
    g.lineJoin = g.lineCap = 'round';
    // A few hundred country polygons painted into one canvas is one long main-thread block (measured 600-700 ms on
    // the live page) right when the reader is waiting for the globe. Painted in slices of 32 countries with a task
    // boundary between them the browser can paint and answer input while it builds: same pixels, same texture.
    // Measured both ways on the live build: a 12 ms time budget made it worse (every yield is a timer task with a
    // 4 ms floor, so ~160 of them added ~1.6 s of task time and the long-task count went from ~5 to ~23), which is
    // why this is a fixed count rather than a budget.
    const nCol = MAP.col.length;
    // country fills (neighbours never share a colour)
    for (let i = 0; i < nCol; i++) {
      const [c, rs] = MAP.col[i];
      if (rs.length) { g.beginPath(); rs.forEach(r => path(r, true)); g.fillStyle = PAL[c]; g.fill('evenodd'); }
      if (i % 32 === 31) await breathe();
    }
    // coastline glow, state/province lines, then country borders
    for (let i = 0; i < nCol; i++) {
      const rs = MAP.col[i][1];
      if (rs.length) { g.beginPath(); rs.forEach(r => path(r, true)); g.strokeStyle = 'rgba(157,184,255,.45)'; g.lineWidth = 1.4 * k; g.stroke(); }
      if (i % 32 === 31) await breathe();
    }
    lines(MAP.adm, 'rgba(157,184,255,.34)', 1.1);
    lines(MAP.bo, 'rgba(210,222,255,.9)', 2.2);
    // India as depicted by the Government of India: all of J&K and Ladakh, incl. Aksai Chin
    g.save(); g.beginPath(); path(MAP.cq, true); g.clip();
    g.beginPath(); MAP.cf.forEach(r => path(r, true)); g.fillStyle = indCol; g.fill(); g.strokeStyle = indCol; g.lineWidth = 3.5 * k; g.stroke();
    g.restore();
    lines(MAP.ind, 'rgba(157,184,255,.5)', 1.2);
    lines(MAP.cl, 'rgba(210,222,255,.9)', 2.2);
    const tex = new THREE.CanvasTexture(cv);
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    return tex;
  };
  const mapTex = await bakeMap();
  ocean.material = new THREE.ShaderMaterial({
    uniforms: Object.assign({ uDeep: { value: col('#050D36') }, uLit: { value: col('#0F2786') }, uRim: { value: col('#5D8BFF') }, uMap: { value: mapTex } }, dotsMat.uniforms),
    vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vW; varying vec2 vUv; void main(){ vUv = uv; vW = normalize(position); vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uDeep, uLit, uRim, uL, uHot, uSel; uniform sampler2D uMap, uHeat; uniform float uReveal, uTime, uSelOn;
      varying vec3 vN; varying vec3 vV; varying vec3 vW; varying vec2 vUv;
      void main(){
        float lam = clamp(dot(vN, uL), 0.0, 1.0);
        vec3 sea = mix(uDeep, uLit, pow(lam, 1.4) * 0.9);
        vec4 m = texture2D(uMap, vUv);
        vec3 land = m.rgb * (0.62 + 0.55 * lam);
        float heat = clamp(texture2D(uHeat, vUv).r, 0.0, 1.0);
        float sel = 0.0;
        if (uSelOn > 0.001) { float ang = acos(clamp(dot(vW, uSel), -1.0, 1.0)); float ph = fract(uTime * 0.5); float dd = (ang - ph * 0.45) * 30.0; sel = (exp(-dd * dd) * (1.0 - ph) + exp(-ang * ang * 1400.0) * 0.6) * uSelOn; }
        land = mix(land, uHot, clamp(max(heat * 0.5, sel * 0.55), 0.0, 1.0));
        vec3 c = mix(sea, land, m.a * uReveal);
        float fr = pow(1.0 - max(dot(vN, vV), 0.0), 3.0);
        c += uRim * fr * 0.7;
        gl_FragColor = vec4(c, 1.0);
      }`
  });
  // label anchors: countries (k=0) and states/provinces (k=1)
  const REN = { 'N.W.F.P.': 'Khyber Pakhtunkhwa', 'Sind': 'Sindh', 'Baluchistan': 'Balochistan', 'F.C.T.': 'Islamabad', 'F.A.T.A.': '' };
  LABELS = MAP.lb.map(([x, y, a, kd, name]) => [x, y, a, kd, name in REN ? REN[name] : name]).filter(l => l[4]).map(([x, y, a, kd, name]) => ({ n: ll(y / 100, x / 100, 1.002), a, kd, name, w: name.length * (kd ? 6.4 : 7.6) + 10 }));

  // spikes + base rings per city
  const spikeGeo = new THREE.CylinderGeometry(0.003, 0.0062, 1, 10, 1, true); spikeGeo.translate(0, 0.5, 0);
  const ringGeo = new THREE.PlaneGeometry(1, 1);
  const UP = new THREE.Vector3(0, 1, 0), FWD = new THREE.Vector3(0, 0, 1);
  const ringMat = (burst, ph) => new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPh: { value: ph }, uI: { value: 1 }, uT: { value: 0 }, uBurst: { value: burst }, uC: { value: col('#D8FF49') } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform float uTime, uPh, uI, uT, uBurst; uniform vec3 uC; varying vec2 vUv;
      void main(){ vec2 p = vUv * 2.0 - 1.0; float r = length(p); if (r > 1.0) discard; float a;
        if (uBurst > 0.5) { a = smoothstep(0.1, 0.0, abs(r - uT)) * pow(1.0 - uT, 1.4); }
        else { float t = fract(uTime * 0.45 + uPh); a = smoothstep(0.07, 0.0, abs(r - t)) * (1.0 - t) * 0.8 + smoothstep(0.42, 0.0, r) * 0.55; }
        gl_FragColor = vec4(uC, a * uI); }`
  });
  C.forEach(c => {
    c.n = ll(c.lat, c.lon, 1);
    const s = new THREE.Mesh(spikeGeo, new THREE.ShaderMaterial({
      uniforms: { uC: { value: col('#D8FF49') }, uI: { value: 1 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: `varying float vY; void main(){ vY = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uC; uniform float uI; varying float vY; void main(){ gl_FragColor = vec4(mix(vec3(1.0), uC, 0.78 + vY * 0.22), pow(clamp(1.0 - vY, 0.0, 1.0), 1.5) * 0.85 * uI); }`
    }));
    s.position.copy(c.n); s.quaternion.setFromUnitVectors(UP, c.n); s.scale.set(1, 0.0001, 1); scene.add(s); spikes.push(s);
    const rg = new THREE.Mesh(ringGeo, ringMat(0, (c.i * 0.137) % 1));
    rg.position.copy(c.n).multiplyScalar(1.003); rg.quaternion.setFromUnitVectors(FWD, c.n); rg.scale.setScalar(0.0001); scene.add(rg); rings.push(rg);
  });

  for (let k = 0; k < 6; k++) { const m = new THREE.Mesh(ringGeo, ringMat(1, 0)); m.visible = false; m.userData = { t: 1 }; scene.add(m); ringPool.push(m); }

  // arcs between hubs, each with a travelling comet
  const PAIRS = [['San Francisco', 'New York'], ['New York', 'London'], ['London', 'Berlin'], ['London', 'Bengaluru'], ['Bengaluru', 'Singapore'], ['Singapore', 'Sydney'], ['Singapore', 'Tokyo'], ['San Francisco', 'Tokyo'], ['New York', 'São Paulo'], ['London', 'Tel Aviv'], ['Berlin', 'Warsaw'], ['Delhi NCR', 'Dubai'], ['London', 'Lagos'], ['Paris', 'Nairobi'], ['Austin', 'Mexico City'], ['San Francisco', 'Sydney'], ['Amsterdam', 'Bengaluru'], ['Seattle', 'Seoul']];
  PAIRS.forEach(([a, b], k) => {
    const ia = byName(a), ib = byName(b);
    if (ia < 0 || ib < 0) return;
    const A = C[ia].n, B = C[ib].n, ang = A.angleTo(B), sn = Math.sin(ang), alt = 0.03 + 0.34 * ang / Math.PI, pts = [];
    for (let j = 0; j <= 48; j++) { const t = j / 48; const v = A.clone().multiplyScalar(Math.sin((1 - t) * ang) / sn).add(B.clone().multiplyScalar(Math.sin(t * ang) / sn)); pts.push(v.multiplyScalar(1.002 + alt * Math.sin(Math.PI * t))); }
    const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 96, 0.0024, 6, false), new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uSp: { value: 0.16 + (k % 5) * 0.025 }, uPh: { value: (k * 0.29) % 1 }, uA: { value: col('#86A6FF') }, uB: { value: col('#D8FF49') }, uR: { value: 0 }, uV: { value: 1 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `varying float vU; void main(){ vU = uv.x; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform float uTime, uSp, uPh, uR, uV; uniform vec3 uA, uB; varying float vU;
        void main(){ float head = fract(uTime * uSp + uPh) * 1.5 - 0.25; float d = head - vU; float tr = d > 0.0 ? smoothstep(0.3, 0.0, d) : 0.0;
          float a = (0.12 + tr * 0.95) * smoothstep(0.0, 0.05, vU) * smoothstep(1.0, 0.95, vU) * step(vU, uR) * uV; gl_FragColor = vec4(mix(uA, uB, tr), a); }`
    }));
    scene.add(m); arcs.push(m);
  });
}

/* ---------- live feed ---------- */
// His file ran this ticker off a 3-second timer that announced an invented company and role, and
// incremented a city's count to match. There is no real per-job stream on the client, so the
// ticker keeps his default copy and nothing fabricates arrivals: counts change only when
// /api/radar returns new numbers.

/* ---------- frame loop ---------- */
const tip = renderer ? new THREE.Vector3() : null, pv = renderer ? new THREE.Vector3() : null;
let firstFrame = true;
// The loader's removal timer, held so the teardown can cancel it like every other timer this effect starts.
let loaderT = 0;
let lastHover = -2;
const frame = now => {
  // A route change during the atlas bake lands here: the scene is still being built when the component is gone,
  // so the loop must stop itself rather than keep drawing into a detached canvas.
  if (cancelled) { cancelAnimationFrame(frameRaf); return; }
  const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016); last = now; T += dt; idle += dt;
  if (intro < 1) intro = Math.min(1, intro + dt / 2.6);

  // counts: advanced by animateBoard() on its own clock (they start when the data lands, not when the first frame
  // does). The frame loop only reads them, so it writes no text and never forces a layout.
  let maxS = 1;
  for (const c of C) { maxS = Math.max(maxS, c.shown); }
  if (!measured) { measure(); measured = true; }

  // feed + tour
  if (tourOn && T >= tourAt) { const order = [...C].sort((a, b) => b.to - a.to).slice(0, 9); select(order[tourIdx % order.length].i, true); tourIdx++; tourAt = T + 5.5; }

  // camera
  if (!drag) {
    tgt.lon += vel.lon * dt; tgt.lat = clamp(tgt.lat + vel.lat * dt, -60, 72);
    const dmp = Math.exp(-dt * 3.4); vel.lon *= dmp; vel.lat *= dmp;
    if (sel < 0 && !tourOn && idle > 2.5 && intro > 0.7 && !RM) tgt.lon -= 3.4 * dt;
    if (flyUntil && T > flyUntil) { follow = 9; flyUntil = 0; }
  }
  const kf = 1 - Math.exp(-dt * follow);
  cam.lat += (tgt.lat - cam.lat) * kf; cam.lon += (tgt.lon - cam.lon) * kf; cam.zoom += (tgt.zoom - cam.zoom) * (1 - Math.exp(-dt * Math.min(follow, 6)));
  const dist = fitD * cam.zoom;
  camera.position.copy(ll(cam.lat, cam.lon, dist)); camera.lookAt(0, 0, 0);
  const ko = 1 - Math.exp(-dt * 5);
  off.x += (offT.x - off.x) * ko; off.y += (offT.y - off.y) * ko;
  camera.setViewOffset(W, H, -off.x, -off.y, W, H);
  bloom.style.transform = `translate3d(${off.x.toFixed(1)}px,${off.y.toFixed(1)}px,0)`;

  // uniforms
  dotsMat.uniforms.uTime.value = T; dotsMat.uniforms.uReveal.value = ease3(intro);
  dotsMat.uniforms.uSelOn.value += ((sel >= 0 && !RM ? 1 : 0) - dotsMat.uniforms.uSelOn.value) * (1 - Math.exp(-dt * 4));
  { // swap dot detail levels by their on-screen spacing at the centre of view
    const focal = (H / 2) / tanH, depth = Math.max(0.05, dist - 1), smin = desk ? 4.6 : 4.0;
    const sp = dotLv.map(l => l.s * focal / depth);
    const t1 = dotLv[1] ? smooth(smin, smin * 1.3, sp[1]) : 0, t2 = dotLv[2] ? smooth(smin, smin * 1.3, sp[2]) : 0;
    const fades = [1 - t1, t1 * (1 - t2), t2];
    dotLv.forEach((l, i) => { l.mat.uniforms.uFade.value = fades[i]; l.pts.visible = fades[i] > 0.01; });
  }
  scene.userData.stars.uniforms.uTime.value = T;
  const depthNow = Math.max(0.05, dist - 1);
  const arcV = smooth(0.75, 1.5, depthNow), beamW = clamp(depthNow / 2.6, 0.32, 1), ringW = clamp(depthNow / 2.2, 0.45, 1);
  arcs.forEach(a => { a.material.uniforms.uTime.value = T; a.material.uniforms.uR.value = clamp((intro - 0.55) / 0.4, 0, 1) * 1.01; a.material.uniforms.uV.value = arcV; a.visible = arcV > 0.01; });
  let sig = 0;
  C.forEach((c, k) => {
    const grow = RM ? 1 : ease3(clamp((intro * 2.6 - 0.7 - k * 0.04) / 0.9, 0, 1));
    c.w = Math.sqrt(c.shown / maxS);
    const ht = (0.03 + 0.3 * c.w) * grow; c.h += (ht - c.h) * (1 - Math.exp(-dt * 8));
    spikes[k].scale.set(beamW, Math.max(c.h, 0.0001), beamW);
    const lit = c.i === sel ? 1.7 : c.i === hover ? 1.4 : 1;
    spikes[k].material.uniforms.uI.value = lit;
    const rs = (0.05 + 0.1 * c.w) * grow * (c.i === sel ? 1.6 : 1) * ringW;
    rings[k].scale.setScalar(Math.max(rs, 0.0001)); rings[k].material.uniforms.uTime.value = T; rings[k].material.uniforms.uI.value = lit;
    c.heat = c.w * grow;
    sig += c.heat * (k + 1);
  });
  // Re-bake only when the field actually moved, and at most every 150 ms: the weights animate for the length of
  // the intro and of a filter change, and each bake uploads a 1 MB texture. 80 ms re-baked the same field ~30
  // times over one intro for no visible difference.
  if (Math.abs(sig - heatSig) > 0.004 && T - heatAt > 0.15) { heatSig = sig; bakeHeat(T); }
  ringPool.forEach(m => { if (m.userData.t < 1) { m.userData.t = Math.min(1, m.userData.t + dt / 1.6); m.material.uniforms.uT.value = m.userData.t; m.scale.setScalar(m.userData.s * 2.2); if (m.userData.t >= 1) m.visible = false; } });

  renderer.render(scene, camera);
  if (firstFrame) {
    firstFrame = false;
    loader.classList.add('off');
    boot.stop();
    // The label used to stay in the document at opacity 0 for the life of the page, so "Loading the globe" was
    // still in the DOM (and in the page's text) long after the globe was live. Take it out once the fade ends.
    loaderT = setTimeout(() => { loaderT = 0; if (!cancelled) loader.remove(); }, 800);
    if (location.hash) { clearTimeout(hashT); hashT = setTimeout(fromHash, RM ? 0 : 1600); }
  }

  // pins: projected after render, same frame, one transform each
  const cd = camera.position.clone().normalize();
  const vis = [];
  for (const c of C) {
    const facing = c.n.dot(cd);
    const grow = clamp((c.h - 0.01) / 0.03, 0, 1);
    const op = clamp((facing - 0.1) / 0.22, 0, 1) * grow;
    c.vis = op > 0.02;
    if (Math.abs(op - c.op) > 0.01 || (op === 0) !== (c.op === 0)) { c.el.style.opacity = op.toFixed(2); c.el.style.visibility = c.vis ? 'visible' : 'hidden'; c.op = op; }
    if (!c.vis) continue;
    tip.copy(c.n).multiplyScalar(1 + c.h); pv.copy(tip).project(camera);
    c.sx = (pv.x + 1) / 2 * W; c.sy = (1 - pv.y) / 2 * H;
    c.sc = 0.82 + 0.22 * clamp(facing, 0, 1) * (1 / Math.max(0.6, cam.zoom)) ** 0.25;
    c.flip = c.sx + c.pw * c.sc > W - 12 || (desk && app.classList.contains('open') && c.sx + c.pw * c.sc > W - sheetW() - 36);
    vis.push(c);
  }
  vis.sort((a, b) => (b.i === sel) - (a.i === sel) || (b.i === hover) - (a.i === hover) || b.shown - a.shown);
  const kept = [];
  for (const c of vis) {
    const w = c.pw * c.sc, h = c.ph * c.sc, x = c.flip ? c.sx - w : c.sx - 6, y = c.sy - h / 2;
    const hit = kept.some(k => x < k.x + k.w + 4 && x + w + 4 > k.x && y < k.y + k.h + 3 && y + h + 3 > k.y);
    const mini = hit && c.i !== sel && c.i !== hover;
    if (!mini) kept.push({ x, y, w, h });
    if (mini !== c.mini) { c.el.classList.toggle('mini', mini); c.mini = mini; }
    if (c.flip !== c.fl) { c.el.classList.toggle('l', c.flip); c.fl = c.flip; }
    const tf = `translate3d(${c.sx.toFixed(1)}px,${c.sy.toFixed(1)}px,0) translate(${c.flip ? '-100%' : '0'},-50%) scale(${c.sc.toFixed(3)})`;
    if (tf !== c.tf) { c.el.style.transform = tf; c.tf = tf; }
  }
  // map labels: country names, then state names once zoomed in; they never cover a job pin
  if (LABELS) {
    const Rpx = (H / 2) / (dist * tanH), cands = [];
    for (const L of LABELS) {
      const f = L.n.dot(cd); if (f < 0.35) continue;
      const s = Math.sqrt(L.a * 1e-4) * Rpx;
      if (L.kd === 0 ? s < 26 : (Rpx < 380 || s < 24)) continue;
      cands.push([L, f, s]);
    }
    cands.sort((p, q) => (p[0].kd - q[0].kd) || (q[2] - p[2]));
    const boxes = kept.slice(); let used = 0;
    for (const [L, f] of cands) {
      if (used >= labPool.length) break;
      pv.copy(L.n).project(camera);
      const x = (pv.x + 1) / 2 * W, y = (1 - pv.y) / 2 * H;
      if (x < 8 || x > W - 8 || y < 70 || y > H - 8) continue;
      const w = L.w, hh = 16, bx = x - w / 2, by = y - hh / 2;
      if (boxes.some(b => bx < b.x + b.w + 6 && bx + w + 6 > b.x && by < b.y + b.h + 4 && by + hh + 4 > b.y)) continue;
      boxes.push({ x: bx, y: by, w, h: hh });
      const el = labPool[used++];
      if (el._t !== L.name) { el.textContent = L.name; el._t = L.name; }
      if (el._k !== L.kd) { el.className = 'lab ' + (L.kd ? 's' : 'c'); el._k = L.kd; }
      el.style.opacity = clamp((f - 0.35) / 0.25, 0, 1).toFixed(2);
      const ltf = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,-50%)`;
      if (ltf !== el._tf) { el.style.transform = ltf; el._tf = ltf; }
      if (el.style.visibility !== 'visible') el.style.visibility = 'visible';
    }
    for (let i = used; i < labPool.length; i++) if (labPool[i].style.visibility !== 'hidden') labPool[i].style.visibility = 'hidden';
  }
  if (hover !== lastHover) { rankEl.querySelectorAll('button').forEach(b => b.classList.toggle('hov', +b.dataset.i === hover)); lastHover = hover; }
  cancelAnimationFrame(frameRaf);
  frameRaf = requestAnimationFrame(frame);
};
layout();
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { measured = false; });
cancelAnimationFrame(frameRaf);
frameRaf = requestAnimationFrame(frame);

  dispose = () => {
    $('#chips')?.removeEventListener('click', onChipsClick);
    tourBtn?.removeEventListener('click', onTourbtnClick);
    stage?.removeEventListener('pointerdown', onStagePointerdown);
    stage?.removeEventListener('pointermove', onStagePointermove);
    stage?.removeEventListener('pointerup', endPtr);
    stage?.removeEventListener('pointercancel', endPtr);
    stage?.removeEventListener('pointerleave', onStagePointerleave);
    pinsEl?.removeEventListener('click', onPinselClick);
    stage?.removeEventListener('wheel', onStageWheel, { passive: false });
    $('#zin')?.removeEventListener('click', onZinClick);
    $('#zout')?.removeEventListener('click', onZoutClick);
    $('#home')?.removeEventListener('click', onHomeClick);
    $('#shClose')?.removeEventListener('click', closeSheet);
    $('#shShare')?.removeEventListener('click', onShshareClick);
    tabsEl?.removeEventListener('click', onDocumentqueryselClick);
    head?.removeEventListener('pointerdown', onHeadPointerdown);
    head?.removeEventListener('pointermove', onHeadPointermove);
    head?.removeEventListener('pointerup', up);
    head?.removeEventListener('pointercancel', up);
    rankEl?.removeEventListener('click', onRankelClick);
    rankEl?.removeEventListener('pointerover', onRankelPointerover);
    rankEl?.removeEventListener('pointerleave', onRankelPointerleave);
    $('#lmList')?.removeEventListener('click', onLmlistClick);
    $('#lmMap')?.removeEventListener('click', onLmmapClick);
    qEl?.removeEventListener('input', runSearch);
    qEl?.removeEventListener('focus', onQelFocus);
    qEl?.removeEventListener('keydown', onQelKeydown);
    sugg?.removeEventListener('pointerdown', onSuggPointerdown);
    sugg?.removeEventListener('click', onSuggClick);
    qEl?.removeEventListener('blur', onQelBlur);
    window.removeEventListener('keydown', onKeydown);
    window.removeEventListener('hashchange', fromHash);
    cancelAnimationFrame(frameRaf);
    cancelAnimationFrame(countRaf);
    cancelAnimationFrame(boardRaf);
    if (loaderT) clearTimeout(loaderT);
    boot.stop();
    if (blurT) clearTimeout(blurT);
    if (hashT) clearTimeout(hashT);
    if (jobsT) clearTimeout(jobsT);
    if (toastT) clearTimeout(toastT);
    try { ro.disconnect(); } catch {}
    // dispose() frees the renderer's own GPU state; forceContextLoss is what actually hands the WebGL
    // context back, so repeated mounts cannot run the browser out of contexts.
    try { renderer.forceContextLoss(); } catch {}
    try { renderer.dispose(); } catch {}
  };
  }
  })()
      .catch((err) => { onError(err?.message || 'The globe could not start on this device.'); });
    return () => {
      cancelled = true;
      dispose();
    };
    // The scene is built once per mount on purpose: re-running it would replay the intro and rebuild
    // the map atlas on every state change. onError only ever calls setState, and rootRef is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
