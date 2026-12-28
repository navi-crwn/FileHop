// Checks every locale against English: same keys, no duplicates, no empty values,
// and every {placeholder} present in both. Exits 1 on the first broken file so CI
// can gate a merge on it. Run with: node tools/check-i18n.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs';

const dir = new URL('../web/src/lib/i18n/', import.meta.url);
const files = readdirSync(dir).filter(f => f.endsWith('.json'));
const base = JSON.parse(readFileSync(new URL('en.json', dir), 'utf8'));
const baseKeys = Object.keys(base);
let failed = false;

// How the app speaks. Indonesian says "kamu", German says "du", as in every HOP app, and Indonesian
// keeps one word for a file and for the browser. Page titles are written "Page · FileHop", and no text
// joins two sentences with a long dash (ordinary punctuation in Russian, so there only titles are checked).
const wording = {
  id: [[/\b(Anda|[Bb]erkas(nya)?|[Pp]eramban)\b/, 'write kamu, file, browser']],
  de: [[/\b(Ihr|Ihre|Ihre[mnrs]|Ihnen)\b|\b\p{L}+en Sie\b/u, 'write du, not Sie']]
};
const longDash = /[—―]|\s–\s/;

for (const f of files) {
  const code = f.replace('.json', '');
  const dict = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
  const keys = Object.keys(dict);
  const missing = baseKeys.filter(k => !(k in dict));
  const extra = keys.filter(k => !(k in base));
  const empty = keys.filter(k => typeof dict[k] !== 'string' || dict[k].trim() === '');

  const vars = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');
  const varMismatch = baseKeys
    .filter(k => k in dict && vars(base[k]) !== vars(dict[k]))
    .map(k => `${k} (${vars(base[k])} vs ${vars(dict[k])})`);

  // The hero is rendered as `h1_pre <em>h1_accent</em>`; the pair has to read as the
  // full sentence `h1` (spaces aside, since Japanese and Chinese use none).
  const squeeze = (s) => String(s ?? '').replace(/\s+/g, '');
  const heroBroken = squeeze(dict['hero.h1_pre']) + squeeze(dict['hero.h1_accent']) !== squeeze(dict['hero.h1']);

  const style = [];
  for (const [re, hint] of wording[code] ?? []) {
    const hits = keys.filter(k => re.test(dict[k]));
    if (hits.length) style.push(`${hint}: ${hits.join(', ')}`);
  }
  const dashes = keys.filter(k => (code !== 'ru' || k.endsWith('title')) && longDash.test(dict[k]));
  if (dashes.length) style.push(`long dash: ${dashes.join(', ')}`);
  const titles = ['app.title', 'dash.title', 'send.title'].filter(k => !/\S · FileHop$/.test(dict[k] ?? ''));
  if (titles.length) style.push(`page title is not "… · FileHop": ${titles.join(', ')}`);

  const problems = [...style];
  if (heroBroken) problems.push('hero.h1_pre + hero.h1_accent is not hero.h1');
  if (missing.length) problems.push(`missing: ${missing.join(', ')}`);
  if (extra.length) problems.push(`extra: ${extra.join(', ')}`);
  if (empty.length) problems.push(`empty: ${empty.join(', ')}`);
  if (varMismatch.length) problems.push(`placeholder mismatch: ${varMismatch.join('; ')}`);

  if (problems.length) {
    failed = true;
    console.error(`✗ ${code}: ${problems.join(' | ')}`);
  } else {
    console.log(`✓ ${code}: ${keys.length} keys`);
  }
}

// The texts that are written outside the dictionaries: the page before any language is known, the
// installed app and the page the server renders.
for (const f of ['../web/index.html', '../web/public/manifest.webmanifest', '../internal/app/changelog.html.tmpl']) {
  const text = readFileSync(new URL(f, import.meta.url), 'utf8');
  if (longDash.test(text)) {
    failed = true;
    console.error(`✗ ${f.slice(3)}: long dash in a text`);
  }
}
const shell = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
for (const t of [`<title>${base['app.title']}</title>`, `<meta property="og:title" content="${base['app.title']}">`]) {
  if (!shell.includes(t)) {
    failed = true;
    console.error(`✗ web/index.html does not carry ${t}`);
  }
}

const expected = ['en', 'zh-CN', 'de', 'id', 'ja', 'pt-BR', 'es', 'fr', 'ru'];
const present = files.map(f => f.replace('.json', ''));
const absent = expected.filter(c => !present.includes(c));
if (absent.length) {
  failed = true;
  console.error(`✗ missing locales: ${absent.join(', ')}`);
}
if (present.includes('ar') || present.some(c => c.startsWith('ar'))) {
  failed = true;
  console.error('✗ Arabic is not part of the family language set');
}

// Keys the code asks for must exist in English, or the card shows the raw key. That covers every
// literal t('…') in the sources and every key core/errors.ts can return (built from codes, so a
// plain search would miss them: `err.yaml_parse` was shown raw for that reason).
const src = new URL('../web/src/', import.meta.url);
const walk = (u) => readdirSync(u).flatMap(n => {
  const c = new URL(n, u);
  return statSync(c).isDirectory() ? walk(new URL(n + '/', u)) : [c];
});
const used = new Set();
for (const f of walk(src).filter(u => /\.(ts|svelte)$/.test(u.pathname))) {
  for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'([a-z0-9_]+\.[a-z0-9_.]*[a-z0-9_])'(?!\s*\+)/gi)) used.add(m[1]);
}
// a converter hands its notes over as keys
for (const f of walk(new URL('lib/core/run/', src))) {
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(/key: '([a-z0-9_.]+)'/g)) used.add(m[1]);
  if (/\bnote: [`'"]/.test(text)) {
    failed = true;
    console.error(`✗ ${f.pathname.split('/').pop()}: a note in one language only`);
  }
}
const errSrc = readFileSync(new URL('lib/core/errors.ts', src), 'utf8');
const codes = errSrc.match(/KNOWN_ERRORS = \[([\s\S]*?)\]/)?.[1] ?? '';
for (const m of codes.matchAll(/'([a-z0-9_]+)'/g)) used.add(`err.${m[1]}`);
const extraKeys = errSrc.match(/ERROR_KEYS = \[([\s\S]*?)\];/)?.[1] ?? '';
for (const m of extraKeys.matchAll(/'(err\.[a-z0-9_]+)'/g)) used.add(m[1]);
const unknown = [...used].filter(k => !(k in base));
if (unknown.length) {
  failed = true;
  console.error(`✗ used in the code but not in en.json: ${unknown.join(', ')}`);
}

process.exit(failed ? 1 : 0);
