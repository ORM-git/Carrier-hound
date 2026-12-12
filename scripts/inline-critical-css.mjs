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

    const output = await critters.process(html);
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
