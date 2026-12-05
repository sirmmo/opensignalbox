// Trains as they look from above: a consist of cars of their real lengths for each kind of train,
// for the station view (src/station.js). The simulation knows a train's length only (its
// category's, game.toml); here that length is made of the cars of a real type of train: a
// high-speed set of eight cars, a regional double-decker, an intercity behind its locomotive, a
// freight train of wagons, New York's M7, M8 and M9 electric cars and the diesel push-pull sets.
// The type's natural length is the sum of its real cars; the number of middle cars is the one
// that comes nearest the simulation's length, and the cars are stretched or shrunk by the few per
// cent left, so the drawn train is exactly as long as the train the interlocking knows.
//
// Liveries are a game's (opts.liveries, by brand or category); the defaults here are plain:
// the category's colour on a light body.

/**
 * The types: cars from the head, each [kind, metres, decks]; `mid` repeats to fit the length.
 * kind: 'power' (a powered end car with a cab), 'cab' (a driving trailer), 'loco', 'car', 'wagon'.
 */
export const TYPES = {
  hs8: { name: 'high-speed set (8 cars)', head: [['power', 26.2, 1]], mid: ['car', 25.0, 1], tail: [['power', 26.2, 1]], n: [4, 10], pan: true, nose: 0.22 },
  tilt7: { name: 'tilting high-speed set (7 cars)', head: [['power', 27.6, 1]], mid: ['car', 26.0, 1], tail: [['power', 27.6, 1]], n: [3, 9], pan: true, nose: 0.2 },
  ic: { name: 'intercity, locomotive and coaches', head: [['loco', 19.5, 1]], mid: ['car', 26.4, 1], tail: [], n: [4, 14], pan: true },
  dd5: { name: 'regional double-deck EMU', head: [['power', 27.4, 2]], mid: ['car', 26.9, 2], tail: [['power', 27.4, 2]], n: [1, 6], pan: true, nose: 0.12 },
  ddpp: { name: 'regional push-pull, double-deck coaches', head: [['loco', 15.8, 1]], mid: ['car', 26.9, 2], tail: [['cab', 27.2, 2]], n: [2, 8], pan: true },
  emu4: { name: 'regional single-deck EMU', head: [['power', 23.2, 1]], mid: ['car', 21.0, 1], tail: [['power', 23.2, 1]], n: [1, 6], pan: true, nose: 0.12 },
  freight: { name: 'freight train', head: [['loco', 19.5, 1]], mid: ['wagon', 19.9, 1], tail: [], n: [6, 40], pan: true },
  m7: { name: 'M7 electric cars', head: [['power', 25.9, 1]], mid: ['car', 25.9, 1], tail: [['power', 25.9, 1]], n: [0, 10], flat: true },
  m8: { name: 'M8 electric cars', head: [['power', 25.9, 1]], mid: ['car', 25.9, 1], tail: [['power', 25.9, 1]], n: [0, 10], flat: true, pan: true },
  m9: { name: 'M9 electric cars', head: [['power', 25.9, 1]], mid: ['car', 25.9, 1], tail: [['power', 25.9, 1]], n: [0, 10], flat: true },
  diesel: { name: 'diesel push-pull, bi-level coaches', head: [['loco', 21.2, 1]], mid: ['car', 25.9, 2], tail: [['cab', 25.9, 2]], n: [2, 10] },
};

/** A small stable hash of a string (FNV-1a), for the choices that vary from train to train. */
export function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/**
 * The type of a train: from its category, brand and route (a timetable row's fields). New York:
 * Metro-North's New Haven line runs M8s, its Hudson diesels beyond Croton-Harmon, the rest M7s;
 * the Long Island Rail Road M7s and M9s, diesels on its unelectrified branches.
 */
export function typeOf(cat, brand = '', route = '', num = '', dest = '') {
  const b = String(brand); const r = String(route); const h = hash(String(num));
  if (cat === 'MERCI') return 'freight';
  if (cat === 'AV') return /argento|silver/i.test(b) ? 'tilt7' : 'hs8';
  if (cat === 'IC') return 'ic';
  if (cat === 'SUB') return 'emu4';
  if (cat === 'COM' || /LIRR|Metro-North|NJ TRANSIT/.test(b)) {
    if (/Metro-North/.test(b)) {
      if (/New Haven|New Canaan|Danbury|Waterbury/.test(r)) return 'm8';
      if (/Hudson/.test(r) && /Poughkeepsie|Beacon|Cold Spring|Peekskill/.test(dest)) return 'diesel';
      return 'm7';
    }
    if (/Oyster Bay|Montauk|Greenport/.test(r) || (/Port Jefferson/.test(r) && /Port Jefferson|Stony Brook|Smithtown/.test(dest))) return 'diesel';
    return h % 3 === 0 ? 'm9' : 'm7';
  }
  return h % 2 ? 'dd5' : 'ddpp';
}

/**
 * A train's consist: { type, name, cars: [{ kind, len, decks, from (metres behind the head) }],
 * len, pan, flat, nose }. `len` is the simulation's length; the cars add up to it exactly.
 */
export function consist(type, len) {
  const T = TYPES[type] || TYPES.dd5;
  const fixed = [...T.head, ...T.tail].reduce((a, c) => a + c[1], 0);
  let n = Math.round((len - fixed) / T.mid[1]);
  n = Math.max(T.n[0], Math.min(T.n[1], n));
  const raw = [...T.head, ...Array.from({ length: n }, () => T.mid), ...T.tail];
  const natural = raw.reduce((a, c) => a + c[1], 0);
  const k = len / natural;
  let at = 0;
  const cars = raw.map(([kind, l, decks]) => { const c = { kind, len: l * k, decks, from: at }; at += l * k; return c; });
  return { type, name: T.name, cars, len, natural: Math.round(natural * 10) / 10, scale: Math.round(k * 1000) / 1000, pan: !!T.pan, flat: !!T.flat, nose: T.nose || 0 };
}

/** The default liveries, by category: plain bodies with the category's colour. */
export const LIVERIES = {
  AV: { body: '#f2f0ea', stripe: '#e0362c', roof: '#9da3a6', nose: '#e0362c' },
  IC: { body: '#e9eef2', stripe: '#2f7bd6', roof: '#8b9196', loco: '#2f7bd6' },
  REG: { body: '#eef1ec', stripe: '#2aa36b', roof: '#8d968f', nose: '#2aa36b' },
  SUB: { body: '#eef0f2', stripe: '#8a5bd0', roof: '#8d9196' },
  MERCI: { body: '#8a5a3c', stripe: '#6d6f70', roof: '#6b4a34', loco: '#c7a13a' },
  COM: { body: '#c9cdd1', stripe: '#3a6fb0', roof: '#a7adb2' },
};
