// Timetables: the trains of a shift. Three sources:
//   - a service plan (a station's typical day: services with a category, the lines they come from
//     and go to, a frequency and an offset, a dwell, platforms, a train-number range), generated
//     into trains for the shift's hours, clearly marked as generated;
//   - an automatic plan for any station (the sandbox): services between the lines that face each
//     other, turnbacks where a station is a terminus;
//   - GTFS (src/gtfs.js), where operators publish it openly.
// Every train: { id, num, cat, from (line id or null: starts here), to (line id or null: ends
// here), arr, dep (seconds after midnight, or null), dwell, plat (platforms it may use, the first
// preferred), len, origin, dest, brand, delay0 (seconds late when it reaches the area), stop
// (false: passes without stopping), next (the train it becomes after turning back), conn
// ([{ from, transfer }]: trains whose passengers it waits for), src ('plan', 'auto', 'gtfs') }.
import { rand } from './rng.js';

export const DEFAULT_CATEGORIES = {
  AV: { len: 200, vmax: 250, acc: 0.5, brake: 0.7, dwell: 120, weight: 2, onTime: 0.55, mean: 6 },
  IC: { len: 300, vmax: 160, acc: 0.35, brake: 0.6, dwell: 150, weight: 1.5, onTime: 0.5, mean: 7 },
  REG: { len: 150, vmax: 140, acc: 0.6, brake: 0.7, dwell: 60, weight: 1, onTime: 0.6, mean: 4 },
  SUB: { len: 120, vmax: 120, acc: 0.7, brake: 0.8, dwell: 45, weight: 1, onTime: 0.65, mean: 3 },
  MERCI: { len: 550, vmax: 100, acc: 0.15, brake: 0.4, dwell: 0, weight: 0.5, onTime: 0.25, mean: 15, early: true },
};

const hhmm = (s) => { const m = Math.round(s / 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
export { hhmm };
/** "07:30" or 450 (minutes) to seconds after midnight. */
export function secs(x) {
  if (typeof x === 'number') return Math.round(x * 60);
  const m = /^(\d+):(\d\d)(?::(\d\d))?$/.exec(String(x).trim());
  if (!m) throw new Error(`not a time: ${JSON.stringify(x)}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
}

/** A delay drawn for a category (seconds), with the day's factor. Freight may run early. */
export function drawDelay(st, cat, factor = 1) {
  const r = rand(st);
  if (cat.early && r < 0.3) return -Math.round(rand(st) * 15 * 60);
  if (r < cat.onTime / factor) return Math.round(rand(st) * 60);
  const u = Math.max(1e-6, rand(st));
  return Math.min(90 * 60, Math.round(-Math.log(u) * cat.mean * 60 * factor));
}

/**
 * Trains from a service plan for [t0, t1] (seconds). plan: { services: [...] } (see the game's
 * stations/*.toml). opts: { categories, delayFactor, density (fraction of trains kept), cancel }.
 */
export function generate(st, plan, t0, t1, opts = {}) {
  const cats = { ...DEFAULT_CATEGORIES, ...(opts.categories || {}) };
  const out = [];
  const lead = opts.lead ?? 20 * 60;
  const byId = new Map();
  for (const sv of plan.services || []) {
    const dirs = [sv];
    if (sv.reverse) dirs.push({ ...sv, id: `${sv.id}-r`, from: sv.to ?? null, to: sv.from ?? null, origin: sv.dest, dest: sv.origin, platforms: sv.platforms_back || sv.platforms, offset: sv.offset_back ?? ((sv.offset ?? 0) + (sv.every ?? 60) / 2), numbers: sv.numbers_back || (sv.numbers ? [sv.numbers[0] + 1, sv.numbers[1], sv.numbers[2] || 2] : null), reverse: false });
    for (const d of dirs) {
      const every = (d.every ?? 60) * 60;
      const first = ((d.offset ?? 0) * 60) % every;
      let n = 0;
      const nums = d.numbers || [10000 + out.length * 7, 99999, 2];
      for (let t = first; t < 30 * 3600; t += every) {
        const at = t;          // the time at the station: arrival, or departure for trains starting here
        if (at < t0 - lead || at > t1) continue;
        if (d.from_time && at < secs(d.from_time)) continue;
        if (d.to_time && at > secs(d.to_time)) continue;
        if (opts.density !== undefined && opts.density < 1 && rand(st) > opts.density) continue;
        const cat = cats[d.cat] || cats.REG;
        const dwell = (d.dwell !== undefined ? d.dwell * 60 : cat.dwell);
        const stop = d.stop !== false;
        const num = String(nums[0] + n * (nums[2] || 2));
        n++;
        if (nums[1] && Number(num) > nums[1]) continue;
        const tr = {
          id: `${d.id}@${hhmm(at).replace(':', '')}`, num, cat: d.cat || 'REG', svc: d.id, src: 'plan',
          from: d.from || null, to: d.to || null,
          arr: d.from ? at : null, dep: d.to ? (d.from ? at + (stop ? dwell : 0) : at) : null,
          dwell: stop ? dwell : 0, plat: (d.platforms || []).map(String), len: d.len ?? cat.len, origin: d.origin || '', dest: d.dest || '',
          brand: d.brand || '', stop, delay0: d.from ? drawDelay(st, cat, opts.delayFactor ?? 1) : 0, conn: [], next: null, turn: d.turn || null, turnMin: d.turn_min ?? 10,
        };
        out.push(tr);
        byId.set(tr.id, tr);
      }
    }
  }
  linkTurns(out, cats);
  connections(out, plan.connections || []);
  out.sort((a, b) => (a.arr ?? a.dep) - (b.arr ?? b.dep) || a.id.localeCompare(b.id));
  return out;
}

/** Terminating trains become the next departure of the service they turn into (or any departure starting here). */
export function linkTurns(trains, cats = DEFAULT_CATEGORIES) {
  const starts = trains.filter((t) => t.from === null && t.dep !== null).sort((a, b) => a.dep - b.dep);
  const taken = new Set();
  for (const t of trains.filter((x) => x.to === null && x.arr !== null).sort((a, b) => a.arr - b.arr)) {
    const minTurn = (t.turnMin ?? 10) * 60;
    const cand = starts.find((s) => !taken.has(s.id) && (t.turn ? s.svc === t.turn : true) && s.dep >= t.arr + minTurn && s.cat === t.cat);
    if (cand) { t.next = cand.id; cand.prev = t.id; taken.add(cand.id); cand.len = t.len; }
  }
  void cats;
}

/** Connections: { from: service, to: service, transfer (minutes), within (minutes) }: the next `to` after each `from`. */
function connections(trains, rules) {
  for (const r of rules) {
    const feeders = trains.filter((t) => t.svc === r.from && t.arr !== null);
    const takers = trains.filter((t) => t.svc === r.to && t.dep !== null);
    for (const f of feeders) {
      const tr = takers.filter((t) => t.dep >= f.arr + (r.transfer ?? 4) * 60 - 60 * 3 && t.dep <= f.arr + (r.within ?? 25) * 60).sort((a, b) => a.dep - b.dep)[0];
      if (tr) tr.conn.push({ from: f.id, transfer: (r.transfer ?? 4) * 60 });
    }
  }
}

/** A plan for any station: services between lines that face each other, turnbacks at a terminus. */
export function autoPlan(net, opts = {}) {
  const lines = net.lines.filter((L) => L.portals.length);
  const R = net.reach;
  const between = (a, b) => [...(R.toPlatforms.get(a) || [])].filter((ref) => R.fromPlatform.get(ref)?.has(b));
  const services = [];
  const pairs = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const A = lines[i]; const B = lines[j];
      const opposite = Math.abs(((A.bearing - B.bearing) % 360 + 360) % 360 - 180) < 70;
      if (!opposite) continue;
      const ab = between(A.id, B.id); const ba = between(B.id, A.id);
      const thru = R.through.get(A.id)?.has(B.id) && R.through.get(B.id)?.has(A.id);
      if (!ab.length || !ba.length) { if (thru) pairs.push({ A, B, ab: [], ba: [], thru: true }); continue; }
      pairs.push({ A, B, ab, ba, thru, w: Math.min(ab.length, ba.length) + A.portals.length + B.portals.length });
    }
  }
  pairs.sort((a, b) => (b.w || 0) - (a.w || 0));
  const name = (L) => L.dest || L.name;
  let k = 0;
  const used = new Set();
  for (const pr of pairs.filter((p) => p.ab.length).slice(0, 4)) {
    const { A, B } = pr;
    used.add(A.id); used.add(B.id);
    const fast = A.speed >= 160 || B.speed >= 160;
    const every = k === 0 ? 30 : 60;
    services.push({ id: `reg${k}`, cat: 'REG', from: A.id, to: B.id, every, offset: 7 + k * 11, dwell: 1, origin: name(A), dest: name(B), platforms: pr.ab, platforms_back: pr.ba, reverse: true, offset_back: 21 + k * 11, numbers: [2000 + k * 200, 2199 + k * 200, 2] });
    services.push({ id: `${fast ? 'av' : 'ic'}${k}`, cat: fast ? 'AV' : 'IC', from: A.id, to: B.id, every: fast ? 60 : 120, offset: 15 + k * 5, dwell: 2, origin: name(A), dest: name(B), platforms: pr.ab, platforms_back: pr.ba, reverse: true, offset_back: 44 + k * 5, numbers: fast ? [9500 + k * 40, 9539 + k * 40, 2] : [600 + k * 40, 639 + k * 40, 2] });
    if (k < 2) services.push({ id: `fr${k}`, cat: 'MERCI', from: A.id, to: B.id, every: 120, offset: 51 + k * 13, stop: false, origin: name(A), dest: name(B), reverse: true, offset_back: 111 + k * 13, numbers: [50000 + k * 100, 50099 + k * 100, 2] });
    k++;
  }
  // Through lines with no platform between them: fast trains passing.
  for (const pr of pairs.filter((p) => !p.ab.length && p.thru).slice(0, 2)) {
    services.push({ id: `pass${k}`, cat: 'AV', from: pr.A.id, to: pr.B.id, every: 60, offset: 25 + k * 7, stop: false, origin: name(pr.A), dest: name(pr.B), reverse: true, offset_back: 55 + k * 7, numbers: [9600 + k * 40, 9639 + k * 40, 2] });
    k++;
  }
  // Lines that reach platforms and can leave the same way: trains come in and turn back.
  for (const L of lines) {
    if (used.has(L.id) && pairs.length) continue;
    const ps = between(L.id, L.id);
    if (!ps.length) continue;
    const every = Math.max(10, Math.round(60 / Math.max(1, Math.min(4, ps.length / 2))));
    services.push({ id: `in${L.id}`, cat: 'REG', from: L.id, to: null, every, offset: 3 + k * 7, dwell: 4, origin: name(L), dest: net.name, turn: `out${L.id}`, turn_min: 12, platforms: ps, numbers: [3000 + k * 100, 3099 + k * 100, 2] });
    services.push({ id: `out${L.id}`, cat: 'REG', from: null, to: L.id, every, offset: 3 + k * 7 + 16, origin: net.name, dest: name(L), platforms: ps, numbers: [3001 + k * 100, 3099 + k * 100, 2] });
    k++;
  }
  void opts;
  return { services, generated: true };
}
