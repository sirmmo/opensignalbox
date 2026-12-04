// Loads a game folder, builds every station's network and plays a minute of every day: the
// quickest check that a game's files are consistent.   node tools/check.mjs <game folder>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadGame, createEngine } from '../src/index.js';

const dir = process.argv[2] || 'examples/junction';
const G = await loadGame((n) => readFileSync(join(dir, n), 'utf8'));
const E = createEngine(G);
console.log(`${G.name}: ${G.stations.length} stations, ${G.days.length} days, ${G.levels.length} levels, ${G.events.length} events`);
for (const day of G.days) {
  const S = G.stations.find((s) => s.id === day.station);
  const net = E.station(JSON.parse(readFileSync(join(dir, S.bundle), 'utf8')));
  const trains = S.feed ? await E.gtfs(S, net, (p) => readFileSync(join(dir, p), 'utf8')) : null;
  const st = E.newShift(net, { seed: 'check', day, plan: S.plan, trains });
  E.run(net, st, 60);
  console.log(`  ${day.id}: ${net.platforms.length} platforms, ${net.routes.length} routes, ${st.tt.length} trains`);
}
