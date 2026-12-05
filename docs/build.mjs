// Builds the documentation site into _site/ from docs/pages/*.md: each page in the template, with
// a contents sidebar; the reference tables generated from the engine itself (the defaults, the
// scripts' hooks and effects, the categories, the Overpass query), so they cannot drift from the
// code; the simulator's real output (docs/data/); the example game, to read and download.
//
//   cd docs && npm ci && node build.mjs     # then serve _site/ (python3 -m http.server -d ../_site)
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { SIM_DEFAULTS, SCORE_DEFAULTS } from '../src/game.js';
import { HOOKS, CMPS, EFFECTS } from '../src/script.js';
import { DEFAULT_CATEGORIES } from '../src/timetable.js';
import { DEFAULT_SPEEDS } from '../src/network.js';
import { stationQuery, surroundingsQuery } from '../src/osm.js';
import { TYPES, consist } from '../src/consist.js';
import { PAX } from '../src/crowd.js';
import { REASONS } from '../src/interlocking.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(root, '_site');
const repo = 'https://github.com/sirmmo/opensignalbox';
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const PAGES = [
  ['index', 'Introduction'],
  ['osm', 'Stations from OpenStreetMap'],
  ['station-view', 'The station view and the panel'],
  ['interlocking', 'The interlocking'],
  ['configuring', 'Configuring a game'],
  ['dirigente-movimento', 'Dirigente Movimento'],
  ['simulator', 'The simulator'],
  ['data', 'Data and licences'],
];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const val = (v) => `<code>${esc(typeof v === 'string' ? `"${v}"` : JSON.stringify(v))}</code>`;
const table = (head, rows) => `<div class="table"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>\n${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('\n')}\n</tbody></table></div>`;
const snake = (k) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

const GENERATED = {
  sim: () => table(['<code>[sim]</code> key', 'Default'], Object.entries(SIM_DEFAULTS).map(([k, v]) => [`<code>${snake(k)}</code>`, val(v)])),
  score: () => table(['<code>[score]</code> key', 'Default'], Object.entries(SCORE_DEFAULTS).map(([k, v]) => [`<code>${snake(k)}</code>`, val(v)])),
  speeds: () => table(['<code>[speeds]</code> key (km/h)', 'Default'], Object.entries(DEFAULT_SPEEDS).map(([k, v]) => [`<code>${k}</code>`, val(v)])),
  categories: () => table(['Category', 'len (m)', 'vmax (km/h)', 'acc / brake (m/s²)', 'dwell (s)', 'weight', 'on time', 'mean delay (min)'],
    Object.entries(DEFAULT_CATEGORIES).map(([k, c]) => [`<code>${k}</code>`, c.len, c.vmax, `${c.acc} / ${c.brake}`, c.dwell, c.weight, c.onTime, `${c.mean}${c.early ? ' (may be early)' : ''}`])),
  hooks: () => `<p>Hooks: ${HOOKS.map((h) => `<code>${h}</code>`).join(', ')}. Comparisons: ${CMPS.map((c) => `<code>${c}</code>`).join(', ')}. Effects: ${EFFECTS.map((e) => `<code>${e}</code>`).join(', ')}.</p>`,
  reasons: () => `<p>${REASONS.map((r) => `<code>${r}</code>`).join(', ')}.</p>`,
  query: () => `<pre><code>${esc(stationQuery(44.5059, 11.3433, 2300))}</code></pre>`,
  around: () => `<pre><code>${esc(surroundingsQuery(44.5059, 11.3433, 700))}</code></pre>`,
  types: () => table(['Type', '', 'Cars (m)', 'At (m)'], Object.entries(TYPES).map(([k, T]) => {
    const len = { hs8: 200, tilt7: 200, ic: 300, dd5: 150, ddpp: 150, emu4: 120, freight: 550 }[k] ?? 250;
    const c = consist(k, len);
    return [`<code>${k}</code>`, T.name, `${[...T.head, T.mid, ...T.tail].map((x) => `${x[0]} ${x[1]}`).join(', ')}`, `${len}: ${c.cars.length} cars, ×${c.scale}`];
  })),
  pax: () => `<p>${Object.entries(PAX).map(([k, v]) => `<code>${k}</code> ${v}`).join(', ')}.</p>`,
};
for (const f of existsSync(join(here, 'data')) ? readdirSync(join(here, 'data')) : []) {
  if (f.endsWith('.txt')) GENERATED[`file:${f.replace(/\.txt$/, '')}`] = () => `<pre class="sim">${esc(readFileSync(join(here, 'data', f), 'utf8').trimEnd())}</pre>`;
}

const slug = (text) => text.toLowerCase().replace(/<[^>]+>/g, '').replace(/&(#\d+|[a-z]+);/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const template = readFileSync(join(here, 'template.html'), 'utf8');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const used = new Set();
for (const [name, title] of PAGES) {
  const toc = [];
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        const id = slug(html);
        if (depth === 2 || depth === 3) toc.push({ depth, id, html });
        if (depth === 1) return `<h1>${html}</h1>\n`;
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${html}</h${depth}>\n`;
      },
    },
  });
  const md = readFileSync(join(here, 'pages', `${name}.md`), 'utf8');
  let body = marked.parse(md).replaceAll('<table>', '<div class="table"><table>').replaceAll('</table>', '</table></div>');
  body = body.replace(/<!--\s*([\w:-]+)\s*-->/g, (m, k) => {
    if (!GENERATED[k]) throw new Error(`${name}.md: nothing generates <!-- ${k} -->`);
    used.add(k);
    return GENERATED[k]();
  });
  const nav = PAGES.map(([n, t]) => `<a href="${n === 'index' ? './' : `${n}.html`}"${n === name ? ' aria-current="page"' : ''}>${t}</a>`).join('\n');
  const contents = toc.map((t) => `<a class="d${t.depth}" href="#${t.id}">${t.html.replace(/<\/?code>/g, '')}</a>`).join('\n');
  const i = PAGES.findIndex(([n]) => n === name);
  const next = PAGES[i + 1] ? `<a class="next" href="${PAGES[i + 1][0]}.html">Next: ${PAGES[i + 1][1]} →</a>` : '';
  const page = template
    .replaceAll('{{title}}', name === 'index' ? 'OpenSignalbox' : `${title} · OpenSignalbox`)
    .replaceAll('{{repo}}', repo)
    .replaceAll('{{version}}', version)
    .replace('{{nav}}', nav)
    .replace('{{contents}}', contents)
    .replace('{{content}}', body)
    .replace('{{next}}', next)
    .replace('{{page}}', name);
  writeFileSync(join(out, name === 'index' ? 'index.html' : `${name}.html`), page);
}
for (const k of ['sim', 'score', 'hooks', 'categories', 'query', 'around', 'types']) if (!used.has(k)) throw new Error(`no page includes <!-- ${k} -->`);

cpSync(join(here, 'style.css'), join(out, 'style.css'));
cpSync(join(here, 'fonts'), join(out, 'fonts'), { recursive: true });
if (existsSync(join(here, 'img'))) cpSync(join(here, 'img'), join(out, 'img'), { recursive: true });
cpSync(join(root, 'examples', 'junction'), join(out, 'examples', 'junction'), { recursive: true });
writeFileSync(join(out, '.nojekyll'), '');
console.log(`_site: OpenSignalbox ${version}, ${PAGES.length} pages`);
