/* HTML read into a small tree, and the tree written as Markdown or as plain text.

   A worker has no DOMParser, so the reading is done here, the way a browser reads a page as far as a text
   needs it: runs of spaces and line breaks count as one space outside <pre>, <p>, <li> and table cells may
   leave out their end tag, an end tag without its start is skipped, and an entity is a character. What
   is text in the page stays text: &lt;b&gt; or 2 * 3 * 4 is escaped where Markdown would read it as markup. */

interface El { tag: string; attrs: Record<string, string>; kids: (string | El)[] }

/* ---- entities ---- */

/** The named characters of HTML 4, in the order of their code points where there is one. */
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"' };
const range = (from: number, names: string) => names.split(' ').forEach((n, i) => { if (n !== '-') NAMED[n] = String.fromCodePoint(from + i); });
range(0xa0, 'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest '
  + 'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig '
  + 'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml');
/** the ones a page may write without the semicolon */
const SHORT = new Set(Object.keys(NAMED));
Object.assign(NAMED, { apos: "'", nbsp: ' ' });
range(0x391, 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho - Sigma Tau Upsilon Phi Chi Psi Omega');
range(0x3b1, 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega');
range(0x2190, 'larr uarr rarr darr harr');
range(0x21d0, 'lArr uArr rArr dArr hArr');
for (const pair of ('OElig152 oelig153 Scaron160 scaron161 Yuml178 fnof192 circ2c6 tilde2dc thetasym3d1 upsih3d2 piv3d6 ensp2002 emsp2003 thinsp2009 zwnj200c zwj200d lrm200e rlm200f '
  + 'ndash2013 mdash2014 lsquo2018 rsquo2019 sbquo201a ldquo201c rdquo201d bdquo201e dagger2020 Dagger2021 bull2022 hellip2026 permil2030 prime2032 Prime2033 lsaquo2039 rsaquo203a oline203e frasl2044 '
  + 'euro20ac image2111 weierp2118 real211c trade2122 alefsym2135 crarr21b5 forall2200 part2202 exist2203 empty2205 nabla2207 isin2208 notin2209 ni220b prod220f sum2211 minus2212 lowast2217 radic221a '
  + 'prop221d infin221e ang2220 and2227 or2228 cap2229 cup222a int222b there42234 sim223c cong2245 asymp2248 ne2260 equiv2261 le2264 ge2265 sub2282 sup2283 nsub2284 sube2286 supe2287 oplus2295 otimes2297 '
  + 'perp22a5 sdot22c5 lceil2308 rceil2309 lfloor230a rfloor230b lang27e8 rang27e9 loz25ca spades2660 clubs2663 hearts2665 diams2666 check2713').split(' ')) {
  const [, name, code] = /^(.*?)([0-9a-f]{3,4})$/.exec(pair)!;
  NAMED[name] = String.fromCodePoint(parseInt(code, 16));
}

/** Entities as characters. One nobody knows, or a number that is no character, stays as it is written. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  const char = (m: string, n: number) => {
    if (n === 0xa0) return ' ';
    if (n >= 0x80 && n <= 0x9f) return new TextDecoder('windows-1252').decode(new Uint8Array([n])); // &#146;, as old pages write ’
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
  };
  return s.replace(/&(?:#x([0-9a-f]{1,8})|#(\d{1,8})|([a-z][a-z0-9]{1,30}))(;|(?![a-z0-9=]))/gi, (m, h, d, name, end) => {
    if (h) return char(m, parseInt(h, 16));
    if (d) return char(m, parseInt(d, 10));
    return Object.hasOwn(NAMED, name) && (end || SHORT.has(name)) ? NAMED[name] : m;
  });
}

/* ---- reading ---- */

const VOID = new Set(['area', 'base', 'basefont', 'br', 'col', 'embed', 'frame', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** what a reader of the page never sees */
const UNSEEN = new Set(['script', 'style', 'noscript', 'template', 'title', 'iframe']);
/** elements whose content is not markup */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'iframe', 'noscript', 'template', 'xmp']);
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'body', 'caption', 'center', 'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'html', 'legend', 'li', 'main', 'menu', 'nav', 'ol', 'optgroup', 'option', 'p', 'pre', 'search', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul', 'xmp']);
/** a start tag that ends an open element of these kinds, unless one of `until` lies between them */
const ENDS: Record<string, { open: string[]; until: string[] }> = {
  li: { open: ['li'], until: ['ul', 'ol', 'menu', 'dir', 'table'] },
  dt: { open: ['dt', 'dd'], until: ['dl', 'table'] },
  dd: { open: ['dt', 'dd'], until: ['dl', 'table'] },
  tr: { open: ['tr'], until: ['table'] },
  td: { open: ['td', 'th'], until: ['tr', 'table'] },
  th: { open: ['td', 'th'], until: ['tr', 'table'] },
  tbody: { open: ['thead', 'tbody', 'tfoot'], until: ['table'] },
  tfoot: { open: ['thead', 'tbody', 'tfoot'], until: ['table'] },
  option: { open: ['option'], until: ['select'] },
  a: { open: ['a'], until: [...BLOCK] }
};
/** an end tag looks no further than this for its start */
const CELL = ['td', 'th', 'caption', 'table'];
const SCOPE: Record<string, string[]> = {
  li: ENDS.li.until, p: [...CELL, 'li', 'blockquote'], table: [],
  td: ['table'], th: ['table'], tr: ['table'], thead: ['table'], tbody: ['table'], tfoot: ['table'], caption: ['table']
};
const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
/** Browsers stop nesting at about 500; the writer below calls itself for every level. */
const DEEPEST = 200;

const SPACE = /[ \t\n\r\f]/;

/** The attributes of the tag whose name ends at `at`, and where the tag ends (-1: it never does). */
function readAttrs(html: string, at: number): { attrs: Record<string, string>; end: number } {
  const attrs: Record<string, string> = Object.create(null);
  let i = at;
  while (i < html.length) {
    while (i < html.length && (SPACE.test(html[i]) || html[i] === '/')) i++;
    if (i >= html.length) break;
    if (html[i] === '>') return { attrs, end: i + 1 };
    const from = i++;
    while (i < html.length && !SPACE.test(html[i]) && html[i] !== '=' && html[i] !== '>' && html[i] !== '/') i++;
    const name = html.slice(from, i).toLowerCase();
    while (i < html.length && SPACE.test(html[i])) i++;
    let value = '';
    if (html[i] === '=') {
      i++;
      while (i < html.length && SPACE.test(html[i])) i++;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        if (close < 0) break;
        value = html.slice(i + 1, close);
        i = close + 1;
      } else {
        const start = i;
        while (i < html.length && !SPACE.test(html[i]) && html[i] !== '>') i++;
        value = html.slice(start, i);
      }
    }
    if (!(name in attrs)) attrs[name] = decodeEntities(value);
  }
  return { attrs, end: -1 };
}

export function readHtml(html: string): El {
  const root: El = { tag: 'body', attrs: {}, kids: [] };
  const open: El[] = [root];
  let tooDeep = 0;
  const top = () => open[open.length - 1];
  const text = (s: string) => {
    if (!s) return;
    const { kids } = top();
    const last = kids[kids.length - 1];
    if (typeof last === 'string') kids[kids.length - 1] = last + decodeEntities(s);
    else kids.push(decodeEntities(s));
  };
  /** close the innermost open element of these kinds, and everything in it */
  const close = (tags: string[], until: string[] = []) => {
    for (let i = open.length - 1; i > 0; i--) {
      if (tags.includes(open[i].tag)) { open.length = i; return; }
      if (until.includes(open[i].tag)) return;
    }
  };

  let at = 0;
  while (at < html.length) {
    const lt = html.indexOf('<', at);
    if (lt < 0) { text(html.slice(at)); break; }
    text(html.slice(at, lt));
    const next = html[lt + 1] ?? '';
    if (next === '!' || next === '?') {
      const comment = html.startsWith('<!--', lt);
      const end = html.indexOf(comment ? '-->' : '>', lt + 2);
      at = end < 0 ? html.length : end + (comment ? 3 : 1);
      continue;
    }
    const closing = next === '/';
    let i = lt + (closing ? 2 : 1);
    if (!/[a-z]/i.test(html[i] ?? '')) { text('<'); at = lt + 1; continue; } // "a < b"
    const from = i;
    while (i < html.length && !SPACE.test(html[i]) && html[i] !== '>' && html[i] !== '/') i++;
    const tag = html.slice(from, i).toLowerCase();
    const { attrs, end } = readAttrs(html, i);
    if (end < 0) break; // the file ends inside a tag, as in a browser nothing of it shows
    at = end;

    if (closing) {
      if (tooDeep > 0) tooDeep--;
      else if (tag === 'p' && !open.some(e => e.tag === 'p')) top().kids.push({ tag: 'p', attrs: {}, kids: [] });
      else close(HEADINGS.includes(tag) ? HEADINGS : [tag], SCOPE[tag] ?? CELL);
      continue;
    }
    const ends = ENDS[tag];
    if (ends) close(ends.open, ends.until);
    if (BLOCK.has(tag)) close(['p'], SCOPE.p);
    const el: El = { tag, attrs, kids: [] };
    if (VOID.has(tag)) { top().kids.push(el); continue; }
    if (RAW_TEXT.has(tag)) {
      const stop = new RegExp(`</${tag}(?=[\\s/>])`, 'gi');
      stop.lastIndex = at;
      const m = stop.exec(html);
      const body = html.slice(at, m ? m.index : html.length);
      if (!UNSEEN.has(tag)) { el.kids.push(tag === 'textarea' ? decodeEntities(body) : body); top().kids.push(el); }
      at = m ? html.indexOf('>', m.index) + 1 || html.length : html.length;
      continue;
    }
    if (open.length > DEEPEST) { tooDeep++; continue; } // its text still counts, one level up
    top().kids.push(el);
    open.push(el);
  }
  return root;
}

/* ---- writing ---- */

const textIn = (el: El): string => el.kids.map(k => (typeof k === 'string' ? k : k.tag === 'br' ? '\n' : textIn(k))).join('');
/** the first character after a child, as far as its parent knows */
function following(el: El, i: number): string {
  for (const k of el.kids.slice(i + 1, i + 9)) {
    const s = typeof k === 'string' ? k : k.tag === 'br' ? '\n' : textIn(k);
    if (s) return s[0];
  }
  return '';
}
const hasBlock = (el: El): boolean => el.kids.some(k => typeof k !== 'string' && (BLOCK.has(k.tag) || hasBlock(k)));
const find = (el: El, tag: string): El[] => el.kids.flatMap(k => (typeof k === 'string' ? [] : k.tag === tag ? [k] : k.tag === 'table' ? [] : find(k, tag)));

const isWord = (c?: string) => !!c && /[\p{L}\p{N}]/u.test(c);
const isGap = (c?: string) => c === ' ' || c === '\n';

/** Text that Markdown would read as markup, made harmless. In the words of a link every bracket counts. */
function escapeMd(s: string, inLink = false): string {
  const tildes = s.indexOf('~') !== s.lastIndexOf('~');
  return s
    .replace(/[\\`]/g, '\\$&')
    .replace(/<(?=[a-z/!?]|$)/gi, '\\<')
    .replace(/&(?=#?\w+;)/g, '&amp;')
    // 3 * 4 and snake_case are no emphasis
    .replace(/[*_]/g, (c, i: number, all: string) =>
      ((isGap(all[i - 1]) && isGap(all[i + 1])) || (c === '_' && isWord(all[i - 1]) && isWord(all[i + 1])) ? c : `\\${c}`))
    .replace(inLink ? /[[\]()]/g : /\](?=[([:])/g, '\\$&')
    .replace(/^( ?)\[(?=[ xX]\] )/, '$1\\[')
    .replace(/~/g, tildes ? '\\~' : '~');
}

/** What is markup only at the start of a line: headings, lists, quotes, rules. */
function escapeStart(s: string): string {
  return s
    .replace(/^(\d{1,9})([.)])(?= |$)/, '$1\\$2')
    .replace(/^(?:#{1,6}(?= |$)|[-+*](?= |$)|>|-+$|=+$)/, '\\$&');
}

/** the spaces before the words, the words, and the spaces after them */
function around(s: string): [string, string, string] {
  const words = s.trim();
  const at = words ? s.indexOf(words) : s.length;
  return [s.slice(0, at), words, s.slice(at + words.length)];
}

class Writer {
  constructor(private md: boolean) {}

  /** Everything inside as running text; `br` is what a <br> becomes there, `inside` the marks already open. */
  inline(el: El, br: string, inside = ''): string {
    const parts: string[] = []; // pieces, because looking at the end of one long growing text is slow
    const end = () => parts[parts.length - 1] ?? '';
    const setEnd = (s: string) => { if (s) parts[parts.length - 1] = s; else parts.pop(); };
    let gap = false; // between two blocks that end up in one line, as in a table cell
    const add = (s: string) => {
      if (!parts.length || isGap(end().slice(-1))) s = s.replace(/^ +/, parts.length ? '' : ' ');
      if (gap && s.trim()) {
        if (parts.length && end() !== br) {
          setEnd(end().trimEnd());
          parts.push(br === '<br>' ? br : ' ');
        }
        s = s.trimStart();
        gap = false;
      }
      if (s) parts.push(s);
    };
    el.kids.forEach((k, i) => {
      if (typeof k === 'string') {
        const flat = k.replace(/[ \t\n\r\f]+/g, ' ');
        add(this.md ? escapeMd(flat, inside.includes('[')) : flat);
      } else if (k.tag === 'br') {
        if (end().endsWith(' ')) setEnd(end().slice(0, -1));
        // two in a row start a new paragraph, more add nothing
        if (parts.length && (end() !== br && end() !== '\n\n' || !br.endsWith('\n'))) parts.push(br);
        else if (end() === br && !inside) setEnd('\n\n');
      } else {
        const block = BLOCK.has(k.tag);
        gap ||= block;
        let piece = this.piece(k, br, inside, gap ? '' : end().slice(-1), () => following(el, i));
        if (this.md && end().endsWith('!') && piece.startsWith('[')) setEnd(end().slice(0, -1) + '\\!'); // "Hi!" before a link is no picture
        if (this.md && end().endsWith('`') && piece.startsWith('`')) piece = ` ${piece}`; // two code samples in a row
        add(piece);
        gap ||= block;
      }
    });
    return parts.join('');
  }

  private piece(k: El, br: string, inside: string, before: string, after: () => string): string {
    const plain = (mark = '') => this.inline(k, br, inside + mark);
    if (k.tag === 'q') return `“${plain().trim()}”`;
    if (!this.md) return k.tag === 'img' ? '' : plain();
    /** The marks go around the words, the spaces stay outside. Where Markdown would not see the mark (a word
        right before **"…, or right after …!**, or another mark), the HTML tag does the same work. */
    const wrap = (mark: string, tag: string) => {
      if (inside.includes(`<${tag}>`)) return plain();
      const [left, words, right] = around(plain(`<${tag}>`));
      if (!words) return left;
      const loose = (c: string, neighbour: string) => !!neighbour && !isGap(neighbour) && !isWord(c) && isWord(neighbour);
      const hidden = /[*_~]/.test(words[0] + words.slice(-1)) || (!left && (loose(words[0], before) || before === mark[0])) || (!right && loose(words[words.length - 1], after()));
      return left + (hidden ? `<${tag}>${words}</${tag}>` : mark + words + mark) + right;
    };
    switch (k.tag) {
      case 'strong': case 'b': return wrap('**', 'strong');
      case 'em': case 'i': case 'cite': case 'dfn': case 'var': return wrap('*', 'em');
      case 'del': case 's': case 'strike': return wrap('~~', 'del');
      case 'code': case 'kbd': case 'samp': case 'tt': {
        const code = textIn(k).replace(/\s+/g, ' ').trim();
        if (!code) return '';
        const fence = '`'.repeat(longest(code, /`+/g) + 1);
        return code.startsWith('`') || code.endsWith('`') ? `${fence} ${code} ${fence}` : fence + code + fence;
      }
      // Markdown has no sign for these, and 10² must not become 102
      case 'sup': case 'sub': { const body = plain(); return body.trim() ? `<${k.tag}>${body}</${k.tag}>` : body; }
      case 'a': {
        const href = target(k.attrs.href);
        if (!href || inside.includes('[')) return plain();
        const [left, words, right] = around(plain('['));
        return words ? `${left}[${words}](${href})${right}` : left;
      }
      case 'img': {
        const alt = escapeMd((k.attrs.alt ?? '').replace(/\s+/g, ' '), true);
        const src = target(k.attrs.src);
        return src ? `![${alt}](${src})` : alt;
      }
      case 'input': return k.attrs.type?.toLowerCase() === 'checkbox' ? ('checked' in k.attrs ? '[x] ' : '[ ] ') : '';
      default: return plain();
    }
  }

  /** The blocks inside an element: paragraphs, lists, tables and so on, each without a line break at its end. */
  blocks(el: El): string[] {
    const out: string[] = [];
    let run: El = { tag: '', attrs: {}, kids: [] };
    const flush = () => {
      const s = around(this.inline(run, this.md ? '  \n' : '\n'))[1];
      if (s) out.push(this.md ? s.split('\n').map(escapeStart).join('\n') : s); // "  \n" is a line break in Markdown
      run = { tag: '', attrs: {}, kids: [] };
    };
    for (const k of el.kids) {
      // a link or a <b> around whole paragraphs is read for its paragraphs, a link around a card as one link
      if (typeof k === 'string' || !(BLOCK.has(k.tag) || (k.tag !== 'a' && hasBlock(k)))) { run.kids.push(k); continue; }
      flush();
      for (const s of this.block(k)) out.push(s); // push(...) runs out of stack at some ten thousand paragraphs
    }
    flush();
    return out;
  }

  private block(k: El): string[] {
    switch (k.tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        const s = this.inline(k, ' ').trim();
        return !s ? [] : [this.md ? `${'#'.repeat(Number(k.tag[1]))} ${s.replace(/#+$/, '\\$&')}` : s];
      }
      case 'hr': return this.md ? ['---'] : [];
      case 'pre': case 'xmp': {
        const code = textIn(k).replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
        if (!this.md) return code ? [code] : [];
        const lang = /\blang(?:uage)?-([\w+#.-]+)/.exec([k, ...find(k, 'code')].map(e => e.attrs.class ?? '').join(' '))?.[1] ?? '';
        const fence = '`'.repeat(Math.max(3, longest(code, /`+/g) + 1));
        return [`${fence}${lang}\n${code}\n${fence}`];
      }
      case 'blockquote': {
        const inner = this.blocks(k);
        if (!inner.length) return [];
        return this.md ? [inner.join('\n\n').replace(/^/gm, '> ').replace(/^> $/gm, '>')] : inner;
      }
      case 'ul': case 'ol': case 'menu': case 'dir': return this.list(k);
      case 'table': return this.table(k);
      default: return this.blocks(k);
    }
  }

  private list(el: El): string[] {
    const items: string[][] = [];
    for (const k of el.kids) {
      if (typeof k !== 'string' && k.tag === 'li') { items.push(this.blocks(k)); continue; }
      // a list straight inside a list belongs to the item before it
      const stray = this.blocks({ tag: '', attrs: {}, kids: [k] });
      if (!stray.length) continue;
      if (items.length) for (const s of stray) items[items.length - 1].push(s);
      else items.push(stray);
    }
    if (!items.length) return [];
    const first = parseInt(el.attrs.start ?? '', 10);
    const isList = (s: string) => /^(- |\d+\. )/.test(s);
    const loose = items.some(b => b.filter(s => !isList(s)).length > 1);
    return [items.map((b, i) => {
      const bullet = el.tag === 'ol' ? `${(first >= 0 ? first : 1) + i}. ` : '- ';
      const body = b.reduce((all, s) => (all ? all + (isList(s) && !loose ? '\n' : '\n\n') + s : s), '');
      return (bullet + body.replace(/\n(?=[^\n])/g, '\n' + ' '.repeat(bullet.length))).trimEnd();
    }).join(loose ? '\n\n' : '\n')];
  }

  private table(el: El): string[] {
    const rows = find(el, 'tr').map(tr => tr.kids.filter((c): c is El => typeof c !== 'string' && (c.tag === 'td' || c.tag === 'th')));
    const caption = find(el, 'caption').flatMap(c => this.blocks(c));
    const cells = rows.flat();
    // a table that only arranges the page (it says so, has one column, or holds tables, code or headings) is read cell by cell
    const arranges = /^(presentation|none)$/i.test(el.attrs.role ?? '') || !rows.some(r => r.length > 1)
      || cells.some(c => ['table', 'pre', 'h1', 'h2', 'h3'].some(t => find(c, t).length));
    if (arranges) {
      return [...caption, ...(cells.length ? cells.flatMap(c => this.blocks(c)) : this.blocks({ ...el, tag: '', kids: el.kids.filter(k => typeof k === 'string' || k.tag !== 'caption') }))];
    }
    // a cell over several rows or columns keeps its place, so the cells after it stay in their column
    const grid: string[][] = rows.map(() => []);
    rows.forEach((row, y) => {
      let x = 0;
      for (const c of row) {
        while (grid[y][x] !== undefined) x++;
        const wide = span(c.attrs.colspan);
        const tall = Math.min(span(c.attrs.rowspan), rows.length - y);
        for (let dy = 0; dy < tall; dy++) for (let dx = 0; dx < wide; dx++) grid[y + dy][x + dx] ??= '';
        grid[y][x] = this.md
          ? this.inline(c, '<br>').trim().replace(/\|/g, '\\|')
          : this.inline(c, ' ').trim();
        x += wide;
      }
    });
    const lines = grid.filter(r => r.length);
    if (!this.md) return [...caption, lines.map(r => Array.from(r, v => v ?? '').join('\t')).join('\n')];
    const width = lines.reduce((w, r) => Math.max(w, r.length), 0);
    const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
    return [...caption, [line(lines[0]), line(Array(width).fill('---')), ...lines.slice(1).map(line)].join('\n')];
  }
}

const longest = (s: string, re: RegExp) => (s.match(re) ?? []).reduce((n, m) => Math.max(n, m.length), 0);
/** colspan and rowspan, as far as a table a person made goes */
const span = (v?: string) => Math.min(Math.max(parseInt(v ?? '', 10) || 1, 1), 100);
/** an address as Markdown takes it; one that runs a script is no address */
function target(url?: string): string {
  const u = (url ?? '').trim().replace(/[\t\n\r]+/g, '');
  if (!u || /^(javascript|vbscript):/i.test(u)) return '';
  return /[\s()<>]/.test(u) ? `<${u.replace(/[<>]/g, c => (c === '<' ? '%3C' : '%3E'))}>` : u;
}

export function htmlToMarkdown(html: string): string {
  return new Writer(true).blocks(readHtml(html)).join('\n\n') + '\n';
}

export function htmlToText(html: string): string {
  return new Writer(false).blocks(readHtml(html)).join('\n\n') + '\n';
}
