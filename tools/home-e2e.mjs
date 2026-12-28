// The boxes of the home page show their whole text, in a real Chromium and a running FileHop.
//
//   PW_DIR=<folder with playwright-core> CHROME=/path/to/chrome node tools/home-e2e.mjs http://localhost:8095
//
// Every language, three widths, with and without reduced motion. A box that hides what does not fit
// (overflow: hidden) must be as tall and as wide as its content. playwright-core is not a dependency of the
// repo (tools/send-e2e.sh shows how to get it).
import { createRequire } from 'node:module';

const base = (process.argv[2] ?? 'http://localhost:8095').replace(/\/$/, '');
const { chromium } = createRequire((process.env.PW_DIR || process.cwd()) + '/')('playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true, args: ['--no-sandbox'] });
let failed = 0;

for (const locale of ['en', 'id', 'de', 'es', 'fr', 'ja', 'pt-BR', 'ru', 'zh-CN']) for (const width of [1440, 1024, 390]) for (const reducedMotion of ['no-preference', 'reduce']) {
  const ctx = await browser.newContext({ locale, reducedMotion, viewport: { width, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(base + '/');
  await page.waitForFunction((l) => document.documentElement.lang === l && document.querySelectorAll('.fmt').length > 0, locale);
  await page.evaluate(() => document.fonts.ready);
  const cut = await page.evaluate(() => {
    // drawings that move outside their box on purpose are not text
    const boxes = [...document.querySelectorAll('.hop-bento > *, .step, .privacy-card, .queue-empty')];
    return boxes.filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1)
      .map((e) => `"${e.innerText.trim().split('\n')[0]}" needs ${e.scrollHeight} px, has ${e.clientHeight}`);
  });
  if (cut.length) failed++;
  console.log(`${cut.length ? 'FAIL' : 'PASS'}  ${locale} ${width}${reducedMotion === 'reduce' ? ' reduced motion' : ''}  ${cut.join('; ')}`);
  await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
