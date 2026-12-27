import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const isRevert = process.argv.includes('--revert');

const targetFiles = [
  path.join(rootDir, 'src', 'app', 'remote', '[slug]', 'page.tsx'),
  path.join(rootDir, 'src', 'app', 'remote', '[slug]', 'titles', 'page.tsx'),
  path.join(rootDir, 'src', 'app', 'remote', 'jobs', '[category]', 'page.tsx'),
];

const RUNTIME_EXPORT = "export const runtime = 'edge';";
const RUNTIME_REGEX = /export\s+const\s+runtime\s*=\s*['"]edge['"];?\r?\n/g;

let modifiedCount = 0;

for (const filePath of targetFiles) {
  if (!fs.existsSync(filePath)) {
    console.warn(`[cloudflare-prebuild] File not found: ${filePath}`);
    continue;
  }

  const content = fs.readFileSync(filePath, 'utf8');

  if (isRevert) {
    if (RUNTIME_REGEX.test(content)) {
      const reverted = content.replace(RUNTIME_REGEX, '');
      fs.writeFileSync(filePath, reverted, 'utf8');
      console.log(`[cloudflare-prebuild] Reverted edge runtime: ${path.relative(rootDir, filePath)}`);
      modifiedCount++;
    } else {
      console.log(`[cloudflare-prebuild] Already clean: ${path.relative(rootDir, filePath)}`);
    }
    continue;
  }

  // Prebuild injection mode
  if (/export\s+const\s+runtime\s*=\s*['"]edge['"]/.test(content)) {
    console.log(`[cloudflare-prebuild] Already configured: ${path.relative(rootDir, filePath)}`);
    continue;
  }

  let updatedContent;
  if (/export const dynamicParams\s*=\s*(false|true);/.test(content)) {
    updatedContent = content.replace(
      /export const dynamicParams\s*=\s*(false|true);/,
      `${RUNTIME_EXPORT}\nexport const dynamicParams = $1;`
    );
  } else if (content.includes('export function generateStaticParams')) {
    updatedContent = content.replace(
      'export function generateStaticParams',
      `${RUNTIME_EXPORT}\nexport function generateStaticParams`
    );
  } else {
    updatedContent = `${RUNTIME_EXPORT}\n${content}`;
  }

  fs.writeFileSync(filePath, updatedContent, 'utf8');
  console.log(`[cloudflare-prebuild] Injected edge runtime: ${path.relative(rootDir, filePath)}`);
  modifiedCount++;
}

const redirectsFile = path.join(rootDir, 'public', '_redirects');
const redirectsBackup = path.join(rootDir, 'public', '_redirects.netlify.bak');

const CLOUDFLARE_REDIRECTS_CONTENT = [
  '# Cloudflare Pages static redirects (no Netlify function proxies, no /* 404 catch-all)',
  '/job-search /jobs 301',
  '/paywall /jobs 301',
  // Legacy job URLs go to the feed with their query string intact. This used to be a 200 proxy to
  // /jobs/detail.html, and on this host that is a proxy to a path the host itself 308s back to the clean
  // URL - so /jobs/detail answered 308 to /jobs/detail forever and every card click landed on
  // ERR_TOO_MANY_REDIRECTS. Cloudflare preserves the query string across a redirect, so ?id= survives;
  // scripts/check-jobs-detail-route.cjs proves it against a live host rather than assuming it.
  '/jobs/detail /jobs 301',
  '/jobs/:id /jobs 301',
  '/jobs/* /jobs 301',
  '',
].join('\n');

if (isRevert) {
  if (fs.existsSync(redirectsBackup)) {
    fs.copyFileSync(redirectsBackup, redirectsFile);
    fs.unlinkSync(redirectsBackup);
    console.log('[cloudflare-prebuild] Restored Netlify public/_redirects');
    modifiedCount++;
  }
} else {
  if (fs.existsSync(redirectsFile)) {
    if (!fs.existsSync(redirectsBackup)) {
      fs.copyFileSync(redirectsFile, redirectsBackup);
    }
    fs.writeFileSync(redirectsFile, CLOUDFLARE_REDIRECTS_CONTENT, 'utf8');
    console.log('[cloudflare-prebuild] Replaced public/_redirects with Cloudflare-safe routing');
    modifiedCount++;
  }
}

console.log(`[cloudflare-prebuild] Complete (${isRevert ? 'revert' : 'inject'}). Modified ${modifiedCount} file(s)/artifact(s).`);
