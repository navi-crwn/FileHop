// Contrast, keyboard focus and dialogs, in a real Chromium and a running FileHop.
//
//   PW_DIR=<folder with playwright-core> CHROME=/path/to/chrome node tools/a11y-e2e.mjs http://localhost:8095
//
// On every page, in light and dark, in each palette and in the Clean style: text has 4.5 : 1 (large text 3 : 1), and
// every stop of the Tab key has an outline of at least 2 px with 3 : 1. Settings and Licenses keep the Tab key inside
// and give the focus back. playwright-core is not a dependency of the repo (tools/send-e2e.sh shows how to get it).
import { createRequire } from 'node:module';

const base = (process.argv[2] ?? 'http://localhost:8095').replace(/\/$/, '');
const { chromium } = createRequire((process.env.PW_DIR || process.cwd()) + '/')('playwright-core');
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true, args: ['--no-sandbox'] });
const page = await (await browser.newContext({ locale: 'en-US', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } })).newPage();
let failed = 0;
const check = (name, wrong) => { if (wrong.length) failed++; console.log(`${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.map((w) => `\n        ${w}`).join('')}`); };

function measure() {
  const cx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const light = (c) => c.slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  const behind = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3]) layers.push(c); if (c[3] === 1) break; }
    return layers.reverse().reduce((under, c) => over(c, under), [255, 255, 255, 1]);
  };
  const name = (el) => `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent).trim().slice(0, 30)}"`;
  window.weakText = () => {
    const weak = new Set();
    for (const el of document.querySelectorAll('body *')) {
      const s = getComputedStyle(el);
      if (/^(SCRIPT|STYLE|OPTION)$/.test(el.tagName) || ![...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
      if (el.closest('[aria-hidden=true], :disabled') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.getBoundingClientRect().width < 2) continue;
      if (rgba(s.color)[3] === 0) continue; // the letters with a colour run
      const under = behind(el);
      const size = parseFloat(s.fontSize);
      const need = size >= 24 || (size >= 18.66 && +s.fontWeight >= 700) ? 3 : 4.5;
      const r = ratio(over(rgba(s.color), under), under);
      if (r < need) weak.add(`${name(el)} has ${r.toFixed(2)}`);
    }
    return [...weak];
  };
  window.weakFocus = () => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const s = getComputedStyle(el);
    if (el.type === 'range') return ''; // the ring is on its thumb, which a script cannot read
    const under = behind(parseFloat(s.outlineOffset) < 0 ? el : el.parentElement);
    const r = s.outlineStyle === 'none' || parseFloat(s.outlineWidth) < 2 ? 0 : ratio(over(rgba(s.outlineColor), under), under);
    return r < 3 ? `${name(el)} has ${r.toFixed(2)}` : '';
  };
}

const LOOKS = ['dark', 'light', 'dark mist', 'light mist', 'dark sand', 'light sand', 'dark clean', 'light clean'];
async function look(which) {
  await page.evaluate((w) => {
    const [theme, extra] = w.split(' ');
    const d = document.documentElement.dataset;
    delete d.palette; delete d.ui; d.theme = theme;
    if (extra === 'clean') d.ui = 'clean'; else if (extra) d.palette = extra;
  }, which);
  await page.waitForTimeout(250); // colours change with a short transition
}
async function readable(where) {
  await page.evaluate(measure);
  for (const which of LOOKS) {
    await look(which);
    check(`${where}, ${which}: text`, await page.evaluate(() => window.weakText()));
    const weak = new Set();
    for (let i = 0, stops = 0; i < 90; i++) {
      await page.keyboard.press('Tab');
      const f = await page.evaluate(() => window.weakFocus());
      if (f === null) { if (stops) break; } else { stops++; if (f) weak.add(f); }
    }
    check(`${where}, ${which}: focus`, [...weak]);
  }
}
/** open a dialog with the keyboard, walk through it with Tab, close it with Escape */
async function holds(name, button) {
  const opener = page.locator(button);
  await opener.focus();
  await page.keyboard.press('Enter');
  const inside = () => page.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest('dialog[open]'));
  const wrong = [];
  await page.waitForTimeout(150);
  if (!(await page.evaluate(() => !!document.activeElement.closest('dialog[open]')))) wrong.push('does not take the focus');
  for (let i = 0; i < 24; i++) { await page.keyboard.press(i < 12 ? 'Tab' : 'Shift+Tab'); if (!(await inside())) { wrong.push(`Tab ${i + 1} leaves it`); break; } }
  await readable(name);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  if (await page.locator('dialog[open]').count()) wrong.push('Escape does not close it');
  if (!(await opener.evaluate((b) => b === document.activeElement))) wrong.push('the focus does not come back to its button');
  check(`${name}: keyboard`, wrong);
  // and with the mouse beside it
  await opener.click();
  await page.waitForTimeout(150);
  await page.mouse.click(5, 450);
  await page.waitForTimeout(150);
  check(`${name}: a click beside it closes it`, (await page.locator('dialog[open]').count()) ? ['still open'] : []);
}

await page.goto(base + '/');
await page.waitForSelector('input.filepicker', { state: 'attached' });
await readable('home page');
const file = (name, text) => ({ name, mimeType: '', buffer: Buffer.from(text) });
await page.setInputFiles('input.filepicker', [file('people.csv', 'a,b\n1,2\n'), file('photo.png', '%PDF-1.4 not a photo'), file('broken.json', '{"a":')]);
await page.waitForSelector('article.card');
await page.keyboard.press('Control+Enter');
await page.waitForSelector('article.card.done');
await page.waitForSelector('article.card.error');
await readable('list of files');
await holds('Settings', 'footer [data-settings]');
await holds('Licenses', 'footer .ft-link >> nth=-1');
// high contrast: the system takes the backgrounds away, and what is on or chosen must still look different
await page.emulateMedia({ forcedColors: 'active' });
await page.locator('footer [data-settings]').click();
await page.waitForTimeout(150);
const face = (sel) => page.evaluate((s) => { const c = getComputedStyle(document.querySelector(s)); return `${c.backgroundColor} ${c.borderColor}`; }, sel);
check('high contrast: a switch that is on', (await face('.switch.on')) === (await face('.switch:not(.on)')) ? ['looks like one that is off'] : []);
await page.keyboard.press('Escape');
check('high contrast: a chosen format', (await face('.chip.on')) === (await face('.chip:not(.on)')) ? ['looks like the others'] : []);
await page.emulateMedia({ forcedColors: 'none' });
for (const path of ['/send', '/changelog']) { await page.goto(base + path); await page.waitForTimeout(500); await readable(path); }
await browser.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
