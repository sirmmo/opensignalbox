// Loading a game folder, the way Lilienstern, OpenColumns, OpenCurator and OpenRogue load one:
//
//   game.toml      the game: [sim] (the interlocking's and the trains' numbers), [score], [speeds],
//                  [[category]] (train kinds), [[station]] (bundles, service plans, GTFS),
//                  [[day]] (shifts: a station, hours, flags for the scripts, star thresholds),
//                  [[level]] (the career: days in order); `include` adds files of the same kind
//   params.toml    its numbers, used as $name in the TOML and the scripts
//   *.gbx          GlassBox rules on the platforms (places) and the concourse
//   *.sbx          event scripts (src/script.js): disturbances, the career's days, bonuses
//   i18n/<lang>.toml  the texts
//
// loadGame(read, opts) takes a function that reads a file of the folder by name (from disk in
// Node, by fetch in a browser) and gives back the game, checked: errors name their file.
import { parseToml } from './toml.js';
import { readParams, applyParams, substitute } from './params.js';
import { Rules, compile } from './glassbox.js';
import { compileScript } from './script.js';
import { DEFAULT_CATEGORIES } from './timetable.js';
import { DEFAULT_SPEEDS } from './network.js';

export class GameError extends Error {
  constructor(errors) {
    super(errors.length === 1 ? errors[0] : `${errors.length} problems:\n  ${errors.join('\n  ')}`);
    this.errors = errors;
  }
}

const list = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const camel = (k) => k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const camelObj = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [camel(k), v]));
export const timeSecs = (x, d) => {
  if (x === undefined) return d;
  if (typeof x === 'number') return Math.round(x * 60);
  const m = /^(\d+):(\d\d)$/.exec(String(x));
  if (!m) throw new Error(`not a time: ${JSON.stringify(x)}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60;
};

export const SIM_DEFAULTS = {
  approach: 2500, runIn: 90, pointTime: 6, releaseDelay: 60, orderDelay: 120, crankDelay: 300, overlap: 50, overlapRelease: 20,
  foul: 20, graceWait: 30, turnMin: 480, crowdDwell: 400, boarding: 300, botEvery: 5, botMaxHold: 6,
};
export const SCORE_DEFAULTS = { perMinute: 1, punctual: 2, connKept: 15, connMissed: -20, order: -25, short: -15, skipped: -60, wrongLine: -50, platformChange: -2 };

/** Reads a game folder. `read(name)` gives a file's text (or a promise of it). */
export async function loadGame(read, opts = {}) {
  const errors = [];
  let params = {};
  try { params = readParams(await read('params.toml'), 'params.toml'); } catch (e) {
    if (!/ENOENT|404/.test(String(e.message))) throw e;
  }
  params = applyParams(params, opts.params || {});
  const docs = [];
  const readToml = async (file) => {
    const text = substitute(params, file, await read(file));
    const { value } = parseToml(text, file);
    docs.push({ file, value });
    for (const inc of list(value.include)) if (inc) await readToml(inc);
  };
  await readToml('game.toml');
  const root = docs[0].value;
  const all = (key) => docs.flatMap((d) => list(d.value[key]).map((x) => ({ x, file: d.file })));
  const table = (key) => Object.assign({}, ...docs.filter((d) => isObj(d.value[key])).map((d) => d.value[key]));

  const G = {
    id: root.id || 'game', name: root.name || 'Untitled', version: root.version || '0.0.0', params,
    languages: list(root.languages || ['en']), language: root.default_language || list(root.languages || ['en'])[0],
    ...SIM_DEFAULTS, ...camelObj(table('sim')),
  };
  G.turnMin = G.turnMin ?? 480;
  G.score = { ...SCORE_DEFAULTS, ...camelObj(table('score')) };
  G.stars = list(table('score').stars).length ? list(table('score').stars) : [0, 100, 200];
  G.speeds = { ...DEFAULT_SPEEDS, ...table('speeds') };
  G.categories = {};
  for (const [k, v] of Object.entries(DEFAULT_CATEGORIES)) G.categories[k] = { id: k, ...v };
  for (const { x, file } of all('category')) {
    if (!x.id) { errors.push(`${file}: a [[category]] needs an id`); continue; }
    G.categories[x.id] = { ...(G.categories[x.id] || DEFAULT_CATEGORIES.REG), id: x.id, ...camelObj(x) };
  }
  G.stations = [];
  for (const { x, file } of all('station')) {
    if (!x.id) { errors.push(`${file}: a [[station]] needs an id`); continue; }
    const s = { ...camelObj(x), id: x.id };
    // Its service plan: a TOML file of [[service]] and [[connection]] tables.
    if (typeof x.plan === 'string') {
      try {
        const { value } = parseToml(substitute(params, x.plan, await read(x.plan)), x.plan);
        s.plan = { services: list(value.service), connections: list(value.connection), lines: value.lines || {}, generated: true };
        if (value.wrong_track !== undefined) s.plan.wrong_track = value.wrong_track;
        if (value.rules !== undefined) s.plan.rules = value.rules;
      } catch (e) { errors.push(e.message); }
    }
    // A station on GTFS may say the same (wrong_track = false, rules = 2, beside its feeds): its
    // plan has no services, only the rules (the trains come from the feeds).
    if ((x.wrong_track !== undefined || x.rules !== undefined) && typeof x.plan !== 'string') {
      s.plan = { services: [], connections: [], lines: {}, generated: false };
      if (x.wrong_track !== undefined) s.plan.wrong_track = x.wrong_track;
      if (x.rules !== undefined) s.plan.rules = x.rules;
    }
    G.stations.push(s);
  }
  G.days = [];
  for (const { x, file } of all('day')) {
    if (!x.id || !x.station) { errors.push(`${file}: a [[day]] needs an id and a station`); continue; }
    if (!G.stations.some((s) => s.id === x.station)) errors.push(`${file}: day ${x.id}: no station ${x.station}`);
    try {
      const start = timeSecs(x.start, 7 * 3600);
      G.days.push({ ...camelObj(x), id: x.id, start, end: x.end ? timeSecs(x.end) : start + (x.hours ?? 2) * 3600, flags: x.flags || {}, stars: x.stars || null });
    } catch (e) { errors.push(`${file}: day ${x.id}: ${e.message}`); }
  }
  G.levels = all('level').map(({ x }) => camelObj(x));
  for (const L of G.levels) for (const d of list(L.days)) if (!G.days.some((y) => y.id === d)) errors.push(`level ${L.id}: no day ${d}`);

  // Scripts: GlassBox rules and events.
  G.gb = new Rules();
  G.gb.declareUnit('platform', 'platform');
  G.gb.declareUnit('concourse', 'concourse');
  for (const m of all('map')) G.gb.declareMap(m.x.id, camelObj(m.x));
  G.events = [];
  for (const file of list(root.scripts)) {
    try {
      const text = substitute(params, file, await read(file));
      compile(G.gb, file, text, ['event']);
      G.events.push(...compileScript(file, text));
    } catch (e) { errors.push(e.message); }
  }
  const names = new Set();
  for (const ev of G.events) { if (names.has(ev.name)) errors.push(`${ev.file}:${ev.line}: event ${ev.name} is declared twice`); names.add(ev.name); }
  G.byHook = new Map();
  for (const ev of G.events) if (ev.on !== 'clock') { const l = G.byHook.get(ev.on) || []; l.push(ev); G.byHook.set(ev.on, l); }
  G.events.forEach((ev) => { if (ev.on === 'clock' || ev.at !== null || ev.every) ev.timed = true; });
  // Only timed events go in the clock's list; hooks in byHook.
  const timed = G.events.filter((ev) => ev.timed);
  G.timed = timed;

  // Texts.
  G.texts = {};
  for (const lang of G.languages) {
    try {
      const { value } = parseToml(await read(`i18n/${lang}.toml`), `i18n/${lang}.toml`);
      G.texts[lang] = flatten(value);
    } catch (e) { if (!/ENOENT|404/.test(String(e.message))) errors.push(e.message); G.texts[lang] = {}; }
  }
  if (errors.length) throw new GameError(errors);
  return G;
}

function flatten(o, pre = '', out = {}) {
  for (const [k, v] of Object.entries(o)) {
    const key = pre ? `${pre}.${k}` : k;
    if (isObj(v)) flatten(v, key, out); else out[key] = v;
  }
  return out;
}
