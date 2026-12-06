// OpenSignalbox: an engine for signal-box games on real stations.
//
//   import { loadGame, createEngine } from './src/index.js';
//   const engine = createEngine(game);                     // a game from loadGame (src/game.js)
//   const net = engine.station(bundle);                    // a station bundle (src/bundle.js)
//   const st = engine.newShift(net, { seed: 'turno-1', day: engine.game.days[0] });
//   engine.command(net, st, { t: 'route', ids: ['S3>S7'] });
//   engine.run(net, st, 60);                               // a minute of the shift
//   engine.view(net, st);                                  // what an interface draws
//   const again = engine.load(net, engine.save(st), { day });   // the same shift, replayed
//   engine.fingerprint(again) === engine.fingerprint(st);
import { makeNetwork } from './network.js';
import { newShift, command, run, save, load, approaching } from './sim.js';
import { aspect } from './interlocking.js';
import { decide } from './bot.js';
import { generate, autoPlan, drawDelay } from './timetable.js';
import { fingerprint } from './fingerprint.js';
import { makeTexts } from './i18n.js';
import { trainShape } from './trains.js';
import { parseGtfs, gtfsTrains } from './gtfs.js';

export { loadGame, GameError } from './game.js';
export { buildStation } from './bundle.js';
export { makeNetwork } from './network.js';
export { fingerprint } from './fingerprint.js';

export function createEngine(G) {
  const nets = new Map();
  const engine = {
    game: G,
    texts: (lang) => makeTexts(G, lang),
    /** The network of a bundle (kept, one per station). */
    station(bundle) {
      const key = `${bundle.id}|${bundle.osm?.timestamp}`;
      if (!nets.has(key)) nets.set(key, makeNetwork(bundle, { approach: G.approach, speeds: G.speeds, overlap: G.overlap }));
      return nets.get(key);
    },
    /** The trains of a day: from opts.trains (GTFS), opts.plan, or an automatic plan. */
    timetable(net, opts = {}) {
      return (st) => {
        const day = opts.day || {};
        if (opts.trains) {
          // A day may take only some operators' trains (its `feeds`, by name).
          const keep = opts.trains.filter((t) => (t.arr ?? t.dep) >= st.t0 - 20 * 60 && (t.arr ?? t.dep) <= st.t1 && (!day.feeds || day.feeds.includes(t.brand)));
          const ids = new Set(keep.map((t) => t.id));
          return keep.map((t) => {
            const x = { ...t, delay0: t.from ? drawDelay(st, G.categories[t.cat] || G.categories.REG, st.mods.delay) : 0 };
            if (x.prev && !ids.has(x.prev)) delete x.prev;
            if (x.next && !ids.has(x.next)) x.next = null;
            return x;
          });
        }
        const plan = opts.plan || autoPlan(net);
        return generate(st, plan, st.t0, st.t1, { categories: G.categories, delayFactor: day.delayFactor ?? 1, density: day.density });
      };
    },
    /**
     * A station's trains from its GTFS feeds ([[station.feed]] in game.toml): read(path) gives a
     * file's text. Each feed: { dir, stops, line (every train comes and goes by it), cat, operator,
     * kinds, platforms, via, headsign, number (see gtfs.js gtfsTrains) }.
     */
    async gtfs(S, net, read) {
      const out = [];
      for (const f of S.feed || []) {
        const files = {};
        for (const n of ['agency.txt', 'stops.txt', 'routes.txt', 'trips.txt', 'stop_times.txt', 'calendar.txt', 'calendar_dates.txt']) {
          try { files[n] = await read(`${f.dir}${n}`); } catch { /* optional files */ }
        }
        const feed = parseGtfs(files);
        const trains = gtfsTrains(feed, { stops: f.stops, date: S.date, net, centre: net.bundle.centre, category: () => f.cat || 'COM', kinds: f.kinds, platforms: f.platforms, via: f.via, headsign: f.headsign, number: f.number });
        for (const t of trains) {
          if (f.line) { if (t.from) t.from = f.line; if (t.to) t.to = f.line; }
          t.brand = t.brand || f.operator || ''; t.id = `${f.operator || 'g'}:${t.id}`;
          if (t.next) t.next = `${f.operator || 'g'}:${t.next}`;
          if (t.prev) t.prev = `${f.operator || 'g'}:${t.prev}`;
          out.push(t);
        }
      }
      return out.sort((a, b) => (a.arr ?? a.dep) - (b.arr ?? b.dep));
    },
    newShift(net, opts = {}) {
      return newShift(G, net, { ...opts, timetable: opts.timetable || engine.timetable(net, opts) });
    },
    command: (net, st, cmd) => command(G, net, st, cmd),
    run: (net, st, seconds) => run(G, net, st, seconds),
    save: (st) => save(st),
    load: (net, data, opts = {}) => load(G, net, data, { ...opts, timetable: opts.timetable || engine.timetable(net, opts) }),
    fingerprint: (st) => fingerprint(st),
    decide: (net, st) => decide(G, net, st),
    aspect: (net, st, sid) => aspect(net, st, sid),
    view: (net, st) => view(G, net, st),
    approaching: (net, st, sid) => approaching(net, st, sid),
  };
  return engine;
}

/** What an interface draws: trains with their shapes, the board, the score. */
export function view(G, net, st) {
  const trains = st.trains.map((tr) => {
    const x = st.tt.find((y) => y.id === tr.tt) || {};
    return {
      id: tr.id, num: tr.num, cat: tr.cat, v: Math.round(tr.v * 3.6), state: tr.state, plat: tr.plat, hold: tr.hold, order: !!tr.order,
      waitSignal: tr.waitSignal, ahead: tr.ahead, shape: trainShape(net, tr), len: tr.len, from: x.from, to: x.to, origin: x.origin, dest: x.dest,
      arr: x.arr, dep: x.dep, delay: delayOf(st, x), wait: Math.round(tr.waitT / 60), readyT: tr.readyT, conn: x.conn || [], brand: x.brand || '',
    };
  });
  const board = st.tt.filter((x) => x.state !== 'done' || (x.departed ?? 0) > st.t - 120).map((x) => ({
    id: x.id, num: x.num, cat: x.cat, brand: x.brand || '', origin: x.origin, dest: x.dest, arr: x.arr, dep: x.dep, from: x.from, to: x.to,
    plat: x.platform ?? x.plat?.[0] ?? null, planned: x.plat?.[0] ?? null, delay: delayOf(st, x), state: x.state, arrived: x.arrived ?? null, departed: x.departed ?? null, stop: x.stop !== false,
  }));
  return { t: st.t, t0: st.t0, t1: st.t1, trains, board, score: st.score, stats: st.stats, end: st.end, auto: st.auto };
}

/** A train's delay as the board shows it, in minutes. */
function delayOf(st, x) {
  if (x.state === 'cancelled') return null;
  if (x.departed !== undefined && x.dep !== null) return Math.max(0, Math.round((x.departed - x.dep) / 60));
  if (x.arrived !== undefined) {
    if (x.dep !== null) return Math.max(0, Math.round((Math.max(st.t, x.dep) - x.dep) / 60), x.arr !== null ? Math.round((x.arrived - x.arr) / 60) : 0);
    return Math.max(0, Math.round((x.arrived - x.arr) / 60));
  }
  const due = x.arr ?? x.dep;
  const eta = x.from ? due + (x.delay0 || 0) : due;
  return Math.max(0, Math.round((Math.max(eta, st.t) - due) / 60));
}
