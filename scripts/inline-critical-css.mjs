/**
 * Inline the critical CSS into the exported HTML.
 *
 * Why this exists: `experimental.optimizeCss` is a no-op for this app. Next 14.2
 * runs Critters from `postProcessHTML`, and that is called from exactly one
 * place, `renderToHTMLImpl` in `server/render.js`, which is the Pages Router
 * document path. Every page here is App Router, so the flag is accepted, prints
 * as an experiment in the build log, and never inlines anything. Running
 * Critters ourselves over the export does the same job after the fact.
 *
 * What it changes: the HTML only. Each exported page gets one inline <style>
 * with the rules its own markup needs, and every stylesheet link is rewritten
 * to the non-blocking preload-with-media pattern. No CSS file is read for
 * writing, reordered, minified or otherwise touched.
 *
 * Known limitation: Critters cannot parse some Tailwind selectors and drops them
 * from the inline block. They stay in the deferred stylesheet, so nothing is
 * lost visually, but the first paint cannot use them. The count is printed on
 * every run so a new one is visible rather than silent.
 */
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import Critters from "critters";

const OUT_DIR = "out";

/**
 * The font files the first paint needs.
 *
 * Deferring the stylesheets also defers every `@font-face` in them, so the font
 * is not even requested until the deferred CSS arrives. Text then paints in the
 * fallback and swaps later, which is a measured layout shift: on the landing at
 * 390x844 it is most of the difference between CLS 0.001 and 0.010. Painting
 * early is the point of this step, so the font has to win the race instead.
 *
 * Preload one face per family the inline block names, and only the face whose
 * unicode-range covers basic Latin (U+0000-00FF). That is the subset a Latin
 * page actually fetches; the other six Inter subsets and the extended Sora one
 * are dead weight and preloading them costs bytes for nothing.
 */
const LATIN_RANGE = "U+0000-00FF";

function fontFilesFor(inlineCss, sheets) {
  const families = new Set();
  for (const match of inlineCss.matchAll(/font-family\s*:\s*([^;}]+)/g)) {
    for (const part of match[1].split(",")) {
      const name = part.trim().replace(/^["']|["']$/g, "").toLowerCase();
      if (name && !/^(inherit|initial|unset|revert|sans-serif|serif|monospace|system-ui|-apple-system)$/.test(name)) {
        families.add(name);
      }
    }
  }

  const files = [];
  for (const sheet of sheets) {
    for (const match of sheet.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
      const body = match[1];
      const family = ((body.match(/font-family\s*:\s*([^;}]+)/) ?? [])[1] ?? "").trim().replace(/^["']|["']$/g, "").toLowerCase();
      const src = (body.match(/url\(([^)]+\.woff2)\)/) ?? [])[1];
      const range = (body.match(/unicode-range\s*:\s*([^;}]+)/) ?? [])[1] ?? "";
      if (!family || !src || !families.has(family)) continue;
      if (!range.includes(LATIN_RANGE)) continue;
      const href = src.replace(/^["']|["']$/g, "");
      if (!files.includes(href)) files.push(href);
    }
  }
  return files;
}

async function findHtmlFiles(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await findHtmlFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".html")) {
      found.push(full);
    }
  }
  return found;
}

async function main() {
  try {
    const info = await stat(OUT_DIR);
    if (!info.isDirectory()) throw new Error("not a directory");
  } catch {
    // Cloudflare builds do not use `output: "export"`, so there is no export to
    // rewrite. Nothing to do, and not a failure.
    console.log(`[critical-css] no ${OUT_DIR}/ directory; skipping`);
    return;
  }

  const files = (await findHtmlFiles(OUT_DIR)).sort();
  const declined = [];
  const critters = new Critters({
    path: OUT_DIR,
    publicPath: "/",
    preload: "media",
    fonts: false,
    ssrMode: true,
    reduceInlineStyles: false,
    logLevel: "warn",
    // Critters declines selectors it cannot parse and says so in a warning. Those
    // rules stay in the deferred stylesheet, so nothing is lost visually, but a
    // new one should be visible in the build log rather than silent.
    logger: {
      info() {},
      warn(message) {
        if (/rules skipped/.test(String(message))) declined.push(String(message));
      },
      error(message) {
        console.error(`[critical-css] ${message}`);
      },
    },
  });

  let rewritten = 0;
  const blocked = [];

  for (const file of files) {
    const html = await readFile(file, "utf8");
    if (!html.includes('rel="stylesheet"')) continue;

    const sheetHrefs = [...new Set([...html.matchAll(/href="(\/_next\/static\/css\/[^"]+\.css)"/g)].map((m) => m[1]))];
    const sheets = [];
    for (const href of sheetHrefs) {
      try {
        sheets.push(await readFile(join(OUT_DIR, href), "utf8"));
      } catch {
        // Not on disk; the link stays and is caught as blocking below.
      }
    }

    const processed = await critters.process(html);
    const inlineCss = (processed.match(/<style[^>]*>([\s\S]*?)<\/style>/) ?? [])[1] ?? "";
    const preloads = fontFilesFor(inlineCss, sheets)
      .map((href) => `<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin>`)
      .join("");
    const output = preloads ? processed.replace(/<style/, `${preloads}<style`) : processed;
    const links = output.match(/<link[^>]*rel="stylesheet"[^>]*>/g) ?? [];
    const stillBlocking = links.filter((link) => !link.includes('media="print"'));
    if (stillBlocking.length > 0) blocked.push([file, stillBlocking.length]);

    if (output !== html) {
      await writeFile(file, output, "utf8");
      rewritten += 1;
    }
  }

  if (blocked.length > 0) {
    // A stylesheet that Critters could not locate stays render-blocking, which is
    // the exact cost this step exists to remove. Fail rather than ship it quietly.
    for (const [file, count] of blocked) {
      console.error(`[critical-css] ${file}: ${count} stylesheet link(s) still blocking`);
    }
    process.exit(1);
  }

  const declinedRules = declined
    .map((message) => Number((message.match(/(\d+) rules? skipped/) ?? [])[1] ?? 0))
    .reduce((total, count) => total + count, 0);

  console.log(
    `[critical-css] inlined ${rewritten} of ${files.length} exported pages` +
      (declinedRules > 0
        ? `; critters declined ${declinedRules} unparseable selector(s), still served in the deferred CSS`
        : "")
  );
}

await main();
