import { politeFetch } from './polite-fetch';

// Per-tenant robots.txt for ATS families whose tenants live on their own subdomain. One GET of
// https://{host}/robots.txt per host per process (cached), through politeFetch's shared pacing lock.
// Rules for * and CareerMonkeBot are read; Allow lines are ignored (conservative); * and $ wildcards are honoured.
const cache = new Map<string, string[]>();
export function clearTenantRobotsCache(): void { cache.clear(); }

export function parseRobotsDisallows(body: string): string[] {
  const out: string[] = [];
  let applies = false;
  let sawRule = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const ua = /^user-agent:\s*(.+)$/i.exec(line);
    if (ua) {
      if (sawRule) { applies = false; sawRule = false; }
      if (/^(\*|careermonkebot)/i.test(ua[1].trim())) applies = true;
      continue;
    }
    sawRule = true;
    const d = /^disallow:\s*(.*)$/i.exec(line);
    if (applies && d && d[1].trim()) out.push(d[1].trim());
  }
  return out;
}

export function robotsBlocks(disallows: string[], path: string): boolean {
  return disallows.some((d) => {
    if (d === '/') return true;
    if (/[*$]/.test(d)) {
      const re = new RegExp('^' + d.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$').replace(/\$$/, '$'));
      return re.test(path);
    }
    return path.startsWith(d);
  });
}

/** True when none of the paths is disallowed on the tenant host. A 404 robots.txt means allowed; any other error rejects. */
export async function tenantAllows(host: string, paths: string[], intervalMs: number): Promise<boolean> {
  let rules = cache.get(host);
  if (!rules) {
    const res = await politeFetch(`https://${host}/robots.txt`, { rateLimitMs: intervalMs, skipRobotsCheck: true, retries: 0 }).catch((e) => {
      if (/\b404\b/.test(String(e && e.message))) return null;
      throw e;
    });
    rules = res && res.ok ? parseRobotsDisallows(await res.text()) : [];
    cache.set(host, rules);
  }
  return !paths.some((p) => robotsBlocks(rules!, p));
}
