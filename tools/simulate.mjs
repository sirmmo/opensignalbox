// The simulator: the dispatcher bot plays shifts and the numbers come out.
//   node tools/simulate.mjs <game folder> [--days a,b] [--runs 5] [--set name=value,...] [--json]
//   node tools/simulate.mjs --station <bundle.json> [--hours 2] [--start 07:00] [--runs 3]   (automatic plan)
// For each day: the score and stars, trains handled, minutes of delay the station added (trains
// held at red signals or kept at platforms past their time), on-time share, connections kept and
// missed, routes refused, trains still waiting at the end, and milliseconds per simulated hour.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadGame, createEngine } from '../src/index.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const runs = Number(opt('runs', 3));
const json = args.includes('--json');
const params = Object.fromEntries((opt('set', '') || '').split(',').filter(Boolean).map((kv) => { const [k, v] = kv.split('='); return [k, Number.isFinite(Number(v)) ? Number(v) : v]; }));

let G; let dir = null; let days;
if (opt('station')) {
  G = { id: 'sim', categories: {}, events: [], byHook: new Map(), stations: [], days: [], levels: [], texts: {}, language: 'en' };
  const base = await loadGame((n) => { if (n === 'game.toml') return 'id = "sim"\nname = "sim"\n'; throw new Error('ENOENT'); });
  G = base;
  const b = JSON.parse(readFileSync(opt('station'), 'utf8'));
  const start = opt('start', '07:00').split(':').map(Number);
  const t0 = start[0] * 3600 + start[1] * 60;
  G.stations = [{ id: b.id, bundleData: b }];
  days = [{ id: 'auto', station: b.id, start: t0, end: t0 + Number(opt('hours', 2)) * 3600, flags: {} }];
} else {
  dir = args[0];
  G = await loadGame((n) => readFileSync(join(dir, n), 'utf8'), { params });
  const want = opt('days', '').split(',').filter(Boolean);
  days = want.length ? G.days.filter((d) => want.includes(d.id)) : G.days;
}
const E = createEngine(G);
const rows = [];
for (const day of days) {
  const S = G.stations.find((s) => s.id === day.station);
  const bundle = S.bundleData || JSON.parse(readFileSync(join(dir, S.bundle), 'utf8'));
  const net = E.station(bundle);
  const acc = { score: 0, stars: 0, trains: 0, added: 0, onTime: 0, kept: 0, missed: 0, refused: 0, left: 0, queued: 0, orders: 0, ms: 0, planned: 0 };
  for (let i = 0; i < runs; i++) {
    const t = Date.now();
    let trains = null;
    if (S.feed) { S.gtfsTrains = S.gtfsTrains || await E.gtfs(S, net, (p) => readFileSync(join(dir, p), 'utf8')); trains = S.gtfsTrains; }
    const st = E.newShift(net, { seed: `sim-${day.id}-${i}`, day, plan: S.plan, trains });
    st.auto = true;
    E.run(net, st, st.t1 - st.t0 + 1);
    acc.ms += Date.now() - t;
    acc.planned += st.tt.length;
    acc.score += st.end.score; acc.stars += st.end.stars; acc.trains += st.stats.trains; acc.added += st.stats.added / 60;
    acc.onTime += st.stats.onTime; acc.kept += st.stats.connKept; acc.missed += st.stats.connMissed; acc.refused += st.stats.refused;
    acc.left += st.trains.filter((x) => x.waitT > 120).length; acc.queued += st.tt.filter((x) => x.queuedAtEnd).length; acc.orders += st.stats.orders;
  }
  const n = runs; const hours = (day.end - day.start) / 3600;
  const r = { day: day.id, station: day.station, runs: n, planned: +(acc.planned / n).toFixed(1), trains: +(acc.trains / n).toFixed(1), score: Math.round(acc.score / n), stars: +(acc.stars / n).toFixed(2), addedMin: Math.round(acc.added / n), onTimePct: Math.round((acc.onTime / Math.max(1, acc.trains)) * 100), connKept: +(acc.kept / n).toFixed(1), connMissed: +(acc.missed / n).toFixed(1), stuck: +((acc.left + acc.queued) / n).toFixed(1), msPerHour: Math.round(acc.ms / n / hours) };
  rows.push(r);
  if (!json) console.log(`${r.day.padEnd(22)} ${r.station.padEnd(18)} trains ${String(r.trains).padStart(5)}/${String(r.planned).padEnd(5)} score ${String(r.score).padStart(5)} stars ${r.stars} added ${String(r.addedMin).padStart(4)} min  on time ${r.onTimePct}%  conn ${r.connKept}/${r.connMissed}  stuck ${r.stuck}  ${r.msPerHour} ms/h`);
}
if (json) console.log(JSON.stringify(rows, null, 1));
