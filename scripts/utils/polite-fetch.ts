/**
 * Polite Fetcher with domain rate limiting, timeout, retries, and robots.txt compliance.
 */

import { withJitter } from "../../src/lib/reliability/jitter";
import { captureRawBody, rawCaptureActive } from "./rawSnapshotCapture";

const USER_AGENT = 'CareerMonkeBot/1.0';
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_RETRIES = 2;
/**
 * The waits in this layer, in one object so a test can run a challenged board without paying real seconds.
 *
 * Production never calls the setter: the defaults are the measured behaviour - one request per second per
 * registrable domain, a 1.5s retry base for a dropped connection and a 5s base for a bot challenge, both doubled
 * per attempt and jittered. A test that stubs `setTimeout` instead of these does not work, and this was learned the
 * hard way: `throttleDomain` re-reads the real clock in a loop, so instant timers spin until the real second passes
 * instead of sleeping through it. The clock the code reads is what has to change.
 */
export const politeTiming = {
  /** Floor between two requests to the same registrable domain. */
  minDomainIntervalMs: 1000,
  /** Base for the retry backoff on a failed request; doubled per attempt, then jittered. */
  retryBackoffMs: 1500,
  /** Base for the retry backoff on a bot challenge; doubled per attempt, then jittered. */
  challengeBackoffMs: 5000,
  /** Floor between requests to a host that has already challenged us. */
  challengedHostIntervalMs: 8000,
};

/** Test-only: change the waits for the rest of the process. Returns the previous values so a caller can restore. */
export function setPoliteTiming(overrides: Partial<typeof politeTiming>): Partial<typeof politeTiming> {
  const previous: Partial<typeof politeTiming> = {};
  for (const key of Object.keys(overrides) as Array<keyof typeof politeTiming>) {
    previous[key] = politeTiming[key];
    const value = overrides[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) politeTiming[key] = value;
  }
  return previous;
}
// Hosts that get a slower per-process floor than the default (one page GET per board, many boards on one host).
// Each shard process throttles on its own, so the aggregate across parallel shards is still higher than this per-process rate.
export const HOST_MIN_INTERVAL_MS: Record<string, number> = {
  'recruiting.paylocity.com': 2000,
  'www.comeet.com': 2000,
  'api.manatal.com': 2000,
  // 20 Dec 2026: 494 rippling boards and 6,401 active rows had not been refreshed since 17 Dec, and the two runs that
  // recorded blocks blocked different boards with no overlap - a fixed blocklist names the same boards every time, a
  // rotating set is throttling. Slower per-process floor, on top of the cool-off below.
  'ats.rippling.com': 2500,
};
export function minIntervalForHost(hostname: string, requestedMs?: number): number {
  return Math.max(requestedMs || politeTiming.minDomainIntervalMs, HOST_MIN_INTERVAL_MS[hostname.toLowerCase()] || 0);
}

// Track timestamp of last request per domain (keyed on registrable domain)
export const lastRequestByDomain = new Map<string, number>();

/**
 * Hosts that answered a bot challenge, and how long we keep asking them slowly (20 Dec, corrected 21 Dec).
 *
 * 20 Dec read the rotating block as throttling and answered it by refusing to ask a challenged host again for fifteen
 * minutes. The next run's report shows what that did: the first rippling board collected the 403, and every board
 * after it was recorded blocked *without a request* - "not asking rippling.com again for another 900s" - so one
 * refusal cost the whole host. That is the abandonment this now forbids.
 *
 * 21 Dec measured the host directly: ats.rippling.com answered 403 (`cf-mitigated: challenge`) to eight requests
 * spaced 2.5s apart with a browser User-Agent and a cookie jar, while api.rippling.com answered 200 to eight rapid
 * requests from the same address. A challenge that every paced request meets is not a rate limit, so waiting longer
 * cannot clear it and no board may be written off on its first refusal.
 *
 * The cool-off therefore slows a host down instead of silencing it: while it runs, requests to that host start at
 * least CHALLENGED_HOST_INTERVAL_MS apart, and every board still gets its own attempt. Per process on purpose, so a
 * new run starts with a clean slate.
 */
export const HOST_BLOCK_COOLDOWN_MS = 15 * 60_000;

/** The floor a challenged host is held to while its cool-off runs. Still asked, just one request at a time. */
export const CHALLENGED_HOST_INTERVAL_MS = 8000;

/**
 * The extra per-host floor a live challenge imposes, or 0 when the host has not challenged us.
 *
 * Read by the fetch loop below, which asks anyway. Nothing in this module turns a cool-off into a skipped request.
 */
export function hostPacingFloorMs(hostname: string, now: number = Date.now()): number {
  return hostBlockRemainingMs(hostname, now) > 0 ? politeTiming.challengedHostIntervalMs : 0;
}
/** The cool-off is keyed on the registrable domain: a rate limit on rippling.com applies to ats. and api. alike. */
function coolOffKey(hostname: string): string {
  const host = (hostname || "").toLowerCase();
  return getRegistrableDomain(host) || host;
}
export const hostBlockedUntil = new Map<string, { until: number; kind: BlockKind }>();

export function noteHostBlock(hostname: string, now: number = Date.now(), cooldownMs: number = HOST_BLOCK_COOLDOWN_MS, kind: BlockKind = 'declared'): void {
  const host = coolOffKey(hostname);
  const until = now + cooldownMs;
  const existing = hostBlockedUntil.get(host);
  if (!existing || existing.until < until) hostBlockedUntil.set(host, { until, kind });
}

export function hostBlockRemainingMs(hostname: string, now: number = Date.now()): number {
  const entry = hostBlockedUntil.get(coolOffKey(hostname));
  if (!entry) return 0;
  return Math.max(0, entry.until - now);
}

/** Test and run-reset helper: forget every cool-off. */
export function clearHostBlocks(): void {
  hostBlockedUntil.clear();
}

// Cache robots.txt disallow rules per registrable domain
export const robotsCache = new Map<string, string[]>();

// Known registrable domains for ATS platforms and public sources
export const KNOWN_REGISTRABLE_DOMAINS = [
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'breezy.hr',
  'recruitee.com',
  'teamtailor.com',
  'personio.de',
  'personio.com',
  'bamboohr.com',
  'workable.com',
  'smartrecruiters.com',
  'careerplug.com',
  'softgarden.io',
  'join.com',
  'commoncrawl.org',
  'githubusercontent.com',
];

/**
 * Extracts the registrable domain (eTLD+1) for rate-limiting and robots caching.
 * Ensures all subdomains of an ATS share the 1 req/s pacing lock and robots rules.
 */
export function getRegistrableDomain(hostname: string): string {
  if (!hostname || typeof hostname !== 'string') return '';
  const cleanHost = hostname.trim().toLowerCase();

  for (const kd of KNOWN_REGISTRABLE_DOMAINS) {
    if (cleanHost === kd || cleanHost.endsWith(`.${kd}`)) {
      return kd;
    }
  }

  const parts = cleanHost.split('.');
  if (parts.length <= 2) {
    return cleanHost;
  }
  return parts.slice(-2).join('.');
}

// Explicitly banned scrapable domains (as requested)
const FORBIDDEN_DOMAINS = [
  'linkedin.com',
  'indeed.com',
  'naukri.com',
  'jobright.ai',
  'jobright.com',
  'glassdoor.com',
  'workday.com',
  'myworkdayjobs.com',
  'ziprecruiter.com',
  'jobspy',
];

/**
 * Sleeps for specified milliseconds.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Each domain has one FIFO tail. Register it synchronously before yielding so
// concurrent callers cannot all read the same last-start timestamp and wake
// together. Settled tails are removed; a rejected wait never poisons the queue.
const domainThrottleTails = new Map<string, Promise<void>>();

/** Serializes request starts within this process, independently per domain. */
export async function throttleDomain(hostnameOrDomain: string, intervalMs = politeTiming.minDomainIntervalMs): Promise<void> {
  if (!Number.isFinite(intervalMs) || intervalMs < 0 || intervalMs > 60_000) {
    throw new Error('Invalid throttle interval (expected 0..60000 milliseconds)');
  }
  const regDomain = getRegistrableDomain(hostnameOrDomain) || hostnameOrDomain;
  const previous = domainThrottleTails.get(regDomain) || Promise.resolve();
  const turn = previous.catch(() => undefined).then(async () => {
    const last = lastRequestByDomain.get(regDomain);
    if (last !== undefined) {
      // Re-check after each timer: delayed scheduling or wall-clock movement
      // must not allow the next queued caller to start beside this one.
      let remaining = intervalMs - (Date.now() - last);
      while (remaining > 0) {
        await sleep(Math.min(remaining, 60_000));
        remaining = intervalMs - (Date.now() - last);
      }
    }
    lastRequestByDomain.set(regDomain, Date.now());
  });
  domainThrottleTails.set(regDomain, turn);
  try {
    await turn;
  } finally {
    if (domainThrottleTails.get(regDomain) === turn) domainThrottleTails.delete(regDomain);
  }
}

/**
 * Checks if target URL domain is strictly forbidden.
 */
export function isForbiddenDomain(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return FORBIDDEN_DOMAINS.some(
      (banned) => hostname === banned || hostname.endsWith(`.${banned}`) || hostname.includes(banned)
    );
  } catch {
    return false;
  }
}

// Hosts whose own robots.txt governs them. The registrable domain's robots.txt belongs to a
// different property (rippling.com marketing site disallows /api, ats.rippling.com does not; customer career sites;
// iCIMS tenants such as careers-gale disallow everything).
export const ROBOTS_OWN_HOSTS = new Set([
  'www.contravault.com',
  'bhive.careers',
  'counton.ai',
  'cloutflow.com',
  'www.clayworks.space',
  'www.atulsia.com',
  'analyttica.com',
  'careers.kalyanjewellers.company',
  'cc.bobabhai.com',
  'duckduckgo.com',
  'jobs.graphon.ai',
  'ixana.ai',
  'wobot.ai',
  'www.aalroot.com',
  'www.bobabhai.com',
  'oslohq.com',
  'anymindgroup.com',
  'careers.nebius.com',
  'satlyt.ai',
  'www.sciplay.com',
  'www.trukky.com',
  'www.bizkonnect.com',
  'hoomanely.com',
  'mphatek.com',
  'netnxt.com',
  'geekyants.com',
  'infevo.ai',
  'careers.kula.ai',
  'www.comeet.com',
  'recruiting.paylocity.com',
  'api.manatal.com',
  'ats.rippling.com',
  // robots.txt is per authority: rippling.com/robots.txt `Disallow: /api` governs rippling.com, and
  // api.rippling.com serves a 404 (no rules). Reading the marketing site's file here would silently stop
  // the per-posting detail fetch, so this host answers for itself.
  'api.rippling.com',
  'careers-here.icims.com',
  'externalsp-spplus.icims.com',
  'jobs.atos.net',
  'jobs.heromotocorp.com',
  'careers.payu.in',
  'jobs.volvogroup.com',
  'jobs.mahindracareers.com',
  'jobs.commscope.com',
  'jobs.zalaris.com',
  'careers.tatapower.com',
  'careers.swissre.com',
  'careers.anz.com',
  'careers.lupin.com',
  'careers.tataelectronics.com',
  'careers.vodafoneidea.com',
  'audentiaresearch.com',
  'blisslers.com',
  'moneykarma.com',
  'vizaiengineering.com',
  'www.brainerhub.com',
  'adenhq.com',
  'aiqod.com',
  'aparsoft.com',
  'avaanindia.com',
  'botspot.app',
  'careers.payoneer.com',
  'contrivya.com',
  'covectorai.in',
  'fluid.ai',
  'gamixlabs.com',
  'gappeo.ai',
  'gothi.in',
  'happenstance.ai',
  'i2b.in',
  'insuremile.in',
  'interfaze.ai',
  'jdaas.com',
  'merchant247.in',
  'octobotics.tech',
  'periyasamyindustriess.com',
  'promptless.ai',
  'qurocare.com',
  'rivet.dev',
  'rudra.io',
  'sourceforge.in',
  'steinmetzmotors.com',
  'stockk.trade',
  'techennia.com',
  'transneuron.com',
  'tryterra.co',
  'tsbi.in',
  'uacc.in',
  'unveilrai.com',
  'video.golpoai.com',
  'virtualcaim.com',
  'wowtruck.in',
  'www.4basecare.com',
  'www.brainvire.com',
  'www.codeailabs.com',
  'www.cybercyko.com',
  'www.decipherzone.com',
  'www.edgerun.com',
  'www.enkept.com',
  'www.finaldose.ai',
  'www.freestyle.sh',
  'www.gunadhyasoft.com',
  'www.lezzoo.com',
  'www.pixalotlabs.com',
  'www.quasiintelligence.ai',
  'www.queuefreehealth.com',
  'www.reliable.ai',
  'www.techmavenit.com',
  'www.technoinfonet.com',
  'www.throughouttechnologies.com',
  'www.turningredmedia.com',
  'www.unpay.co',
  'www.vectortechnics.com',
  'www.webbeez.com',
  'zenquip.com',
  'ebwg.fa.us2.oraclecloud.com',
  'egug.fa.us2.oraclecloud.com',
  'eofd.fa.us6.oraclecloud.com',
  'eofe.fa.us2.oraclecloud.com',
  'fa-escq-saasfaprod1.fa.ocs.oraclecloud.com',
  'fa-etvl-saasfaprod1.fa.ocs.oraclecloud.com',
  'fa-ewjt-saasfaprod1.fa.ocs.oraclecloud.com',
  'iabgcp.fa.ocs.oraclecloud.com',
  'iablcp.fa.ocs.oraclecloud.com',
  'ibqbjb.fa.ocs.oraclecloud.com',
  '4x4advisory.com',
  'acuverconsulting.com',
  'alphacom.in',
  'altilium.tech',
  'aquapuretechnologies.in',
  'bridgestonetec.com',
  'careers.trinetrawireless.com',
  'dodladairy.com',
  'easyship.co.in',
  'eleusis.co.in',
  'enliva.co.in',
  'floridaconsulting.in',
  'fortressenvira.co.in',
  'hemitonglobal.com',
  'innaccel.com',
  'iprimeserv.com',
  'kritikalsolutions.com',
  'learningspiral.co.in',
  'lexplosion.in',
  'logisofttechinc.com',
  'lonartech.com',
  'lsarecruit.co.uk',
  'maintec.com',
  'mannara-tech.com',
  'ottonomy.io',
  'palni.com',
  'pgbhagwatca.com',
  'proprealtysolutions.in',
  'rivvun.ai',
  'saranshinc.com',
  'seertechsystems.com',
  'sigosoft.com',
  'skvindia.com',
  'solarsmart.co.in',
  'spinetechnologies.com',
  'talentshape.in',
  'techversantinfotech.com',
  'thereformdesign.com',
  'thetechclouds.com',
  'trackso.in',
  'trois.in',
  'urclogistics.com',
  'vayanafinserv.com',
  'vgenomics.in',
  'vyomikdrones.com',
  'www.absyz.com',
  'www.ahomtech.com',
  'www.amrutsoftware.com',
  'www.cadsindia.com',
  'www.digitalpopeye.com',
  'www.eglogics.com',
  'www.freshgravity.com',
  'www.galaxyfreight.com',
  'www.geminisoftware.com',
  'www.inavan.com',
  'www.indusnovateur.com',
  'www.inubesolutions.com',
  'www.kovaion.com',
  'www.lntechnosoft.com',
  'www.techtreeit.com',
  'www.voxelgrids.com',
  'www.waisldigital.com',
  'www.wati.com',
  'abjayon.com',
  'agneypolysoft.com',
  'aitrich.com',
  'amperehourenergy.com',
  'atidiv.com',
  'avihealthcare.com',
  'blackstraw.ai',
  'boharr.com',
  'bolsterlegal.com',
  'brainyneurals.com',
  'bridgegapconsultants.com',
  'careers.voltanova.in',
  'clean-water.co.in',
  'codeboardtech.com',
  'dashamlabs.com',
  'eternalrobotics.com',
  'etrio.in',
  'firmway.in',
  'fusion-consulting.com',
  'gimo.vn',
  'hodusoft.com',
  'howrahferrous.com',
  'iaastha.com',
  'impelsys.com',
  'infobeans.ai',
  'infosparkles.com',
  'intersolarsystems.com',
  'itorizon.com',
  'ixsight.com',
  'k2technologies.in',
  'kairostech.com',
  'kambala.co.in',
  'kappal.co',
  'kifiya.com',
  'klearnow.ai',
  'mangalaminfotech.com',
  'meduzzen.com',
  'metley.in',
  'motionmatics.in',
  'msglobal.co.in',
  'neoquant.com',
  'nians.com',
  'niramai.com',
  'notus.co.in',
  'nuware.com',
  'optimizedelectrotech.com',
  'point2tech.com',
  'polymator.com',
  'pricol.com',
  'prizor.in',
  'qbadvisory.com',
  'qluster.co',
  'quanfluence.com',
  'rakeshmasala.com',
  'responsivemts.com',
  'sacumen.com',
  'salary-hero.com',
  'securiumsolutions.com',
  'senrysa.com',
  'shreekatariya.com',
  'singhi.com',
  'solarsure.in',
  'solversindia.net',
  'spacewood.in',
  'ssfmgroup.com',
  'sweken.com',
  'todtechnologies.in',
  'trchadha.com',
  'truglobal.com',
  'uncia.ai',
  'upsidelearning.com',
  'vitara.ag',
  'www.accordion.com',
  'www.acsenagriscience.com',
  'www.aparnaenterprisesltd.com',
  'www.atinatechnology.in',
  'www.catalydd.com',
  'www.clari5.com',
  'www.francismedical.com',
  'www.germin8.com',
  'www.global-csg.com',
  'www.graycelltech.com',
  'www.impigertech.com',
  'www.introlligent.com',
  'www.irbureau.com',
  'www.krishtechnolabs.com',
  'www.matrixbsindia.com',
  'www.meron.com',
  'www.micromitti.com',
  'www.nordquantique.com',
  'www.omniscient.co.in',
  'www.pinnacle.in',
  'www.prowesssoft.com',
  'www.scisafetyalliance.com',
  'www.servosys.com',
  'www.simpplr.com',
  'www.symphonycorp.com',
  'www.taaltech.com',
  'www.teqdiligent.com',
  'www.teralumensolutions.com',
  'www.vensum.com',
  'www.verolt.com',
  'www.vtnetzwelt.com',
  'www.wattlecorp.com',
  'www.winwire.com',
  'www.xinthe.com',
  'www.zoondia.com',
  'xceptionallearning.com',
  'xtranetindia.com',
  'zimetrics.com',
  'ornnova.com',
  'ozonetel.com',
  'www.e-pspl.com',
  'tryperdiem.com',
  'proximity.tech',
  'ravical.com',
  'societies.ai',
  'runable.com',
  'www.safcurl.com',
  'www.scikey.ai',
  'www.serole.com',
  'solaraceenergy.com',
  'jobs.solarwinds.com',
  'www.updoertechnology.com',
  'volantissemi.ai',
  'websenor.com',
  'xdlinx.space',
  'nanoforgeai.com',
  'www.bucketlistt.com',
  'calliora.com',
  'adharai.com',
  'cerebraix.com',
  'codex.xyz',
  'www.completeproductionresources.com',
  'www.aeva.com',
  'www.controlhub.com',
  'www.embitel.com',
  'equiwiz.com',
  'www.estuate.com',
  'etleap.com',
  '4iapps.com',
  'grafito.in',
  'granter.ai',
  'www.hud.ai',
  'alpha10x.com',
  'inpharmd.com',
  'klarent.ai',
  'amionyx.com',
  'www.masycoda.com',
  'www.mojo.vision',
  'newsreach.in',
  'nousresearch.com',
  'nuacem.com',
  'careers.omp.com',
  'www.onespan.com',
  'www.onething.design',
  'www.opsinsecurity.com',
  'www.oraipl.com',
  'www.osavul.cloud',
  'www.oscp.com',
  'www.oway.io',
  'pally.com',
  'perit.ai',
  'useperry.com',
  'www.filevine.com',
  'careers.plutomobility.in',
  'www.arkinfo.in',
  'arkenlabs.de',
  'www.prismdata.com',
  'www.profinch.com',
  'prospectatech.com',
  'quabyt.com',
  'quippyapp.com',
  'ars-traffic.com',
  'www.randstadusa.com',
  'www.artie.com',
  'raven-trading.com',
  'www.reactor.inc',
  'ascent-hr.com',
  'retrievant.com',
  'rhinexa.ai',
  'riaadvisory.com',
  'www.seotechexperts.com',
  'siyanee.com',
  'softoasistech.com',
  'atmosphericai.com',
  'soket.ai',
  'spectrumft.com',
  'spotable.com',
  'squaredcircle.in',
  'www.usestable.com',
  'stand8.io',
  'startale.com',
  'www.stellarinfo.com',
  'strattek.in',
  'aufaittechnologies.com',
  'augur.ml',
  'superbar.ai',
  'www.sygnext.com',
  'syos-aerospace.com',
  'www.talus.bio',
  'tasklet.ai',
  'www.tata.com',
  'techiedoods.in',
  'temporal.io',
  'careers.thescalers.com',
  'www.thirdlayer.inc',
  'www.trantorinc.com',
  'www.trcconsulting.org',
  'www.trmlabs.com',
  'tulip.co',
  'unicoconnect.com',
  'www.usergems.com',
  'absurd.com',
  'www.veracyte.com',
  'www.wave.com',
  'www.weaverobotics.com',
  'www.wishfin.com',
  'www.xicom.biz',
  'zeitview.hire.trakstar.com',
  'www.zemosolabs.com',
  'zentekinfosoft.com',
  'zeromatter.com',
  'zipher.ai',
  'careers.belvedir.ai',
  'bisedge.careers.flair.hr',
  'acentecom.com',
  'bitrixinfotech.com',
  'www.bizeebuy.com',
  'www.bold.com',
  'booko.com',
  'boomsupersonic.com',
  'www.buildbuddy.io',
  'www.cannondesign.com',
  'casco.com',
  'cast.ai',
  'cedcoss.com',
  'cepialabs.com',
  'careers.circuitmind.io',
  'clinicsoncloud.com',
  'www.code1.dev',
  'aerchain.io',
  'www.controlcase.com',
  'corgi.com',
  'cortexrobot.ai',
  'cosinerobots.com',
  'datautechnologies.ai',
  'devoxsoftware.com',
  'dipole.com',
  'dodo.ai',
  'www.dognosis.tech',
  'www.donracks.com',
  'www.drafted.ai',
  'drenbio.com',
  'drone-port.in',
  'www.ecsfin.com',
  'efference.ai',
  'careers.ellow.io',
  'endureair.com',
  'www.enso.bot',
  'careers.epyr.co',
  'www.fieldwire.com',
  'www.flexsin.com',
  'www.galaxysolarenergy.com',
  'www.alfaapanels.com',
  'gramener.com',
  'www.opentalent.in',
  'growthware.com',
  'www.handoff.ai',
  'www.hawkvision.ai',
  'www.heaptrace.com',
  'www.hexaagents.com',
  'www.heylist.com',
  'hycosys.in',
  'alpha-grep.com',
  'www.ibsfulcro.com',
  'imposglobal.com',
  'www.infaisystems.com',
  'inflowtechnologies.com',
  'www.initiatefirst-is.com',
  'www.intelegencia.com',
  'intellentech.com',
  'interfere.com',
  'www.irvxsoftlabs.com',
  'kalepa.com',
  'kilowott.com',
  'www.konrad.com',
  'careers.kovai.co',
  'lightberry.com',
  'linewise.io',
  'madrasengineering.in',
  'angelandgenie.com',
  'meleys.ai',
  'www.mindrops.com',
  'anuvaya.com',
  'movingatoms.ai',
  'nexorityinfotech.com',
  'careers.nodus-compute.ai',
  'nuraltech.com',
  'acubeinnovations.com',
  'allsecurex.com',
  'appstekcorp.com',
  'axis-india.com',
  'bitchief.in',
  'botberrysolutions.com',
  'bronco.ai',
  'capitalos.com',
  'careers.aoitgroup.com',
  'cogfocus.com',
  'creonnect.com',
  'cropdata.in',
  'darwinrobotics.ai',
  'deonenergy.in',
  'e2e.com',
  'endee.io',
  'enertechups.com',
  'erp.rtcamp.com',
  'finlytyx.com',
  'fourvectors.com',
  'getavora.ai',
  'getfinn.us',
  'gofrogo.in',
  'gradious.com',
  'greenaadhaar.com',
  'greenfi.ai',
  'grhombustech.com',
  'gromo.in',
  'hamming.ai',
  'hexalog.in',
  'indianippon.com',
  'indinatus.com',
  'indnix.com',
  'inspironlabs.com',
  'intertoons.com',
  'lamarhealth.com',
  'lightsprint.ai',
  'luna.co.in',
  'manicule.com',
  'marklo.ai',
  'nervecells.ai',
  'neuralcraft.co',
  'nexvoria.tech',
  'noah.com',
  'ourworldindata.org',
  'oxide.computer',
  'pango.ai',
  'pathshodh.com',
  'phicommerce.com',
  'plane.so',
  'portx.io',
  'pplio.com',
  'provenmetal.com',
  'pubx.recruit.charliehr.com',
  'rannlab.com',
  'reliancegames.com',
  'revyl.com',
  'rhise.ai',
  'roark.ai',
  'scrypt.swiss',
  'seal.run',
  'securitybrigade.com',
  'servo7.com',
  'skillpad.co',
  'solvatechnology.com',
  'sonexos.com',
  'syncrowin.com.au',
  'tactful.ai',
  'taigabilling.com',
  'tamminainfotech.com',
  'tensorsolution.in',
  'thinkbeestechnologies.com',
  'thinkingmachines.ai',
  'tilicho.in',
  'topkey.io',
  'truckx.com',
  'tubescience.com',
  'us.cmrsurgical.com',
  'ushur.ai',
  'vegacompass.com',
  'vomyra.com',
  'whop.com',
  'www.5paisa.com',
  'www.ailytics.ai',
  'www.aptatek.com',
  'www.arcade.dev',
  'www.archa.com.au',
  'www.assetcues.com',
  'www.atoss.com',
  'www.cipherdata.ai',
  'www.comparables.ai',
  'www.drivio.in',
  'www.dvaraeregistry.com',
  'www.enhanceit.com',
  'www.fairly.com',
  'www.figmentglobal.com',
  'www.heycharge.com',
  'www.hiyamee.com',
  'www.jarmin.ai',
  'www.kaleidofin.com',
  'www.kwan-tek.com',
  'www.latolabs.io',
  'www.mangoapps.com',
  'www.mindstix.com',
  'www.navasys.co.in',
  'www.newscatcherapi.com',
  'www.niroggyan.com',
  'www.nirva.life',
  'www.optimizegeo.ai',
  'www.otter-health.com',
  'www.pingaura.ai',
  'www.prosights.co',
  'www.qwqer.in',
  'www.rapidcanvas.ai',
  'www.ravn.com',
  'www.relari.ai',
  'www.scarlet.cc',
  'www.scispot.com',
  'www.shipsy.ai',
  'www.shopify.com',
  'www.simplsales.ai',
  'www.sirona.tech',
  'www.skypher.co',
  'www.sugamgroup.com',
  'www.taxgpt.com',
  'www.technource.com',
  'www.thinkbridge.com',
  'www.useopenwrench.com',
  'www.utopaistudios.com',
  'www.velvu.in',
  'www.w3villa.com',
  'www.ziventra.com',
  'xminds.com',
  'xrlabs.ai',
  'yassir.com',
  'zenergize.in',
  'zenero.world',
  'zeoncharging.com',
  'zeropath.com',
  'zeroset.com',
  'zycosoft.com',
  '2isolutions.com',
  '99brightminds.com',
  'citrusbug.com',
  'digitalaptech.com',
  'innovelenergy.com',
  'intech-systems.com',
  'interrait.com',
  'jeena.com',
  'kravemart.com',
  'lumafertility.com',
  'saventech.com',
  'spines.com',
  'submer.com',
  'tringapps.com',
  'www.extentia.com',
  'www.glycoera.com',
  'www.msrcosmos.com',
  'www.testrigtechnologies.com',
  'aeronsystems.com',
  'bricknbolt.com',
  'bulbul.tv',
  'cogniphi.com',
  'easyrewardz.com',
  'edureka.co',
  'enliteresearch.com',
  'eyemantra.in',
  'greenaero.in',
  'helloparent.com',
  'hoopr.ai',
  'intellicar.in',
  'jasper.ai',
  'kimbal.io',
  'kredent.com',
  'krsnaadiagnostics.com',
  'lsdigital.com',
  'm1xchange.com',
  'market-pulse.in',
  'massivemobility.in',
  'matrix-geo.com',
  'metafashion.in',
  'modussecure.com',
  'neogeoinfo.com',
  'nugen.in',
  'onebanc.ai',
  'produktiv.ai',
  'rentok.com',
  'scobserver.in',
  'seezo.io',
  'serigenmed.com',
  'simplotel.com',
  'speedioo.com',
  'sporthood.in',
  'starair.in',
  'strawcture.com',
  'strideahead.io',
  't9l.com',
  'taoautomation.com',
  'telioev.com',
  'toppersnotes.com',
  'trueartis.com',
  'tsallaaerospace.com',
  'twidpay.com',
  'twyn.org',
  'valetez.com',
  'vetnet.social',
  'without.live',
  'worldsolar.in',
  'xbattery.energy',
  'xiotz.com',
  'yangpoo.com',
  'zango.ai',
  'zipgrid.com',
]);

/**
 * Inspects registrable domain robots.txt for disallow rules matching User-Agent or *.
 */
export async function isAllowedByRobotsTxt(url: string): Promise<boolean> {
  try {
    const parsedUrl = new URL(url);
    const host = parsedUrl.hostname.toLowerCase();
    const domainKey = ROBOTS_OWN_HOSTS.has(host) ? host : getRegistrableDomain(parsedUrl.hostname);
    const pathname = parsedUrl.pathname;

    if (!robotsCache.has(domainKey)) {
      try {
        const robotsUrl = `https://${domainKey}/robots.txt`;
        const res = await fetch(robotsUrl, {
          headers: { 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(6000),
        });

        if (res.ok) {
          const body = await res.text();
          const disallowedPaths: string[] = [];
          const lines = body.split('\n').map((l) => l.trim());
          let appliesToUs = false;

          for (const line of lines) {
            if (/^User-agent:\s*(CareerMonkeBot|\*)/i.test(line)) {
              appliesToUs = true;
            } else if (/^User-agent:/i.test(line)) {
              appliesToUs = false;
            } else if (appliesToUs && /^Disallow:\s*(.*)/i.test(line)) {
              const match = line.match(/^Disallow:\s*(.*)/i);
              const path = match ? match[1].trim() : '';
              if (path) disallowedPaths.push(path);
            }
          }
          robotsCache.set(domainKey, disallowedPaths);
        } else {
          // If 404 or not found, robots.txt doesn't disallow
          robotsCache.set(domainKey, []);
        }
      } catch {
        robotsCache.set(domainKey, []);
      }
    }

    const disallows = robotsCache.get(domainKey) || [];
    for (const disallow of disallows) {
      if (disallow === '/') return false;
      if (pathname.startsWith(disallow)) return false;
    }

    return true;
  } catch {
    return true;
  }
}

export interface PoliteFetchOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
  skipRobotsCheck?: boolean;
  rateLimitMs?: number;
}

/**
 * Performs a polite HTTP request with rate limiting, retries, and robots.txt enforcement.
 */
export async function politeFetch(url: string, options: PoliteFetchOptions = {}): Promise<Response> {
  if (isForbiddenDomain(url)) {
    throw new Error(`Scraping forbidden for target domain: ${url}`);
  }

  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retries = MAX_RETRIES,
    skipRobotsCheck = false,
    rateLimitMs,
    headers = {},
    ...rest
  } = options;

  // A host that challenged us earlier is still asked: the cool-off raises its floor below, and refusing the request
  // here is what lost every board behind the first one on 20 Dec.
  if (!skipRobotsCheck) {
    const allowed = await isAllowedByRobotsTxt(url);
    if (!allowed) {
      throw new Error(`Access disallowed by robots.txt: ${url}`);
    }
  }

  const parsedUrl = new URL(url);
  const regDomain = getRegistrableDomain(parsedUrl.hostname) || parsedUrl.hostname;
  let attempt = 0;
  let lastError: Error | null = null;

  while (attempt <= retries) {
    const hostFloor = Math.max(minIntervalForHost(parsedUrl.hostname, rateLimitMs), hostPacingFloorMs(parsedUrl.hostname));
    await throttleDomain(regDomain, hostFloor);

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      const response = await fetch(url, {
        ...rest,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json, text/xml, application/xml, text/plain, */*',
          ...headers,
        },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      // Handle 429 Too Many Requests with retry
      if (response.status === 429 && attempt < retries) {
        attempt++;
        const retryAfter = response.headers.get('Retry-After');
        const waitMs = retryAfter ? parseInt(retryAfter, 10) * 1000 : withJitter(2000 * Math.pow(2, attempt));
        console.warn(`[politeFetch] 429 received from ${parsedUrl.hostname}. Retrying in ${waitMs}ms...`);
        await sleep(waitMs);
        continue;
      }

      if (!response.ok) {
        const status = response.status;
        const err: any = new Error(`HTTP error ${status} (${response.statusText}) for ${url}`);
        // A 4xx other than 408/429/403 does not become a success by waiting. Retrying it burns the source's
        // budget and reports a blocked or gone board as a slow one: measured 2026-12-11 on a greenhouse
        // board answering 404, the first response said so in 0.2s and the retry ladder took 4.7s to say
        // the same thing.
        if (status >= 400 && status < 500 && status !== 408 && status !== 429 && status !== 403) err.nonRetryable = true;
        err.httpStatus = status;
        // A challenge is a block, not a failure: the caller classifies it so a working board is never counted dead.
        const kind = blockKindOf(response);
        if (kind) {
          err.challenge = true;
          err.blockKind = kind;
          // Stop asking this host for the rest of the run: the next board's request would meet the same wall and
          // push a soft rate limit into a hard one.
          noteHostBlock(getRegistrableDomain(parsedUrl.hostname) || parsedUrl.hostname, Date.now(), HOST_BLOCK_COOLDOWN_MS, kind);
        }
        throw err;
      }

      return response;
    } catch (err: any) {
      lastError = err;
      if (err?.nonRetryable) throw err;
      attempt++;
      if (attempt <= retries) {
        // A challenge is the site telling us to go away, so it gets a longer wait than a dropped connection. Both are
        // retried: the board is not abandoned on the first refusal (21 Dec).
        const backoffMs = err?.challenge
          ? withJitter(politeTiming.challengeBackoffMs * Math.pow(2, attempt - 1))
          : withJitter(politeTiming.retryBackoffMs * Math.pow(2, attempt - 1));
        console.warn(
          `[politeFetch] Attempt ${attempt} failed for ${url} (${err.message}). Retrying in ${backoffMs}ms...`
        );
        await sleep(backoffMs);
      }
    }
  }

  throw lastError || new Error(`Failed to fetch ${url} after ${retries + 1} attempts`);
}

/**
 * Convenient wrapper to fetch and parse JSON with politeFetch.
 */
/**
 * True when a non-OK response is a bot challenge rather than the site being broken or gone.
 *
 * 20 Dec 2026: ats.rippling.com answered every board with a Cloudflare challenge (403, `Just a moment...`) and the
 * ingest recorded it as a source failure on thirteen working boards. A challenge says the fetcher was turned away,
 * not that the board is dead, so it must not count toward a board being disabled.
 */
export type BlockKind = 'declared' | 'inferred';

/**
 * How a challenge was recognised, not merely that it was.
 *
 * `declared` is the site telling us: Cloudflare's `cf-mitigated: challenge` header names the challenge outright.
 * `inferred` is us guessing from a 403/503 behind a cloudflare server header, which is the broad reading that keeps a
 * working board in rotation but can also be wrong about a board that really is gone. Keeping the two apart is what
 * lets the report age them differently - an inferred block that persists is the one case worth a person's attention.
 */
export function blockKindOf(response: { status: number; headers?: { get(name: string): string | null } }): BlockKind | null {
  if (response.status !== 403 && response.status !== 503) return null;
  const headers = response.headers;
  if (!headers || typeof headers.get !== 'function') return null;
  const mitigated = headers.get('cf-mitigated');
  if (mitigated && /challenge/i.test(mitigated)) return 'declared';
  const server = (headers.get('server') || '').toLowerCase();
  return server.includes('cloudflare') ? 'inferred' : null;
}

/** Kept for callers that only need the yes/no; the kind is what the report uses. */
export function isBotChallenge(response: { status: number; headers?: { get(name: string): string | null } }): boolean {
  return blockKindOf(response) !== null;
}

export async function politeFetchJson<T>(url: string, options?: PoliteFetchOptions): Promise<T> {
  const res = await politeFetch(url, options);
  if (!rawCaptureActive()) return (await res.json()) as T; // snapshots off: unchanged path
  const body = await readCapturedBody(res, url);
  return JSON.parse(new TextDecoder().decode(body)) as T;
}

export class UnreadableBodyError extends Error {
  readonly name = 'UnreadableBodyError';
}

// Only callers that reject a null response may fold malformed JSON into their shape check.
// HTTP failures, timeouts and blocks must keep their original classification.
export function invalidJsonAsNull(err: unknown): null {
  if (err instanceof SyntaxError) return null;
  throw err;
}

/** Row 25: keeps the exact response bytes for a raw snapshot (body, response URL and Content-Type only). */
async function readCapturedBody(res: Response, url: string): Promise<Uint8Array> {
  const body = new Uint8Array(await res.arrayBuffer());
  captureRawBody(res.url || url, res.headers.get("content-type"), body);
  return body;
}

/**
 * Convenient wrapper to fetch raw text/XML with politeFetch.
 */
export async function politeFetchText(url: string, options?: PoliteFetchOptions): Promise<string> {
  const res = await politeFetch(url, options);
  if (!rawCaptureActive()) return await res.text(); // snapshots off: unchanged path
  return new TextDecoder().decode(await readCapturedBody(res, url));
}
