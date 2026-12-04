// Shared by the tests: the saved OpenStreetMap extracts (tests/fixtures, (c) OpenStreetMap
// contributors, ODbL), their bundles, the example game.
import { readFileSync } from 'node:fs';
import { buildStation } from '../src/bundle.js';
import { makeNetwork } from '../src/network.js';
import { loadGame, createEngine } from '../src/index.js';

const here = (p) => new URL(p, import.meta.url).pathname;
export const SPECS = {
  'san-ruffillo': { id: 'san-ruffillo', name: 'Bologna San Ruffillo', lat: 44.4626716, lon: 11.3730831, reach: 600 },
  pianoro: { id: 'pianoro', name: 'Pianoro', lat: 44.3805968, lon: 11.3407395, reach: 600 },
  casalecchio: { id: 'casalecchio', name: 'Casalecchio di Reno', lat: 44.4743616, lon: 11.2762664, reach: 600, platformRadius: 300 },
};
const cache = new Map();
export function fixture(id) { return JSON.parse(readFileSync(here(`fixtures/${id}.osm.json`), 'utf8')); }
export function bundle(id) {
  if (!cache.has(id)) cache.set(id, buildStation(fixture(id), SPECS[id]));
  return cache.get(id);
}
export function net(id, opts = {}) { return makeNetwork(bundle(id), { approach: 1500, ...opts }); }

let game = null;
export async function example() {
  if (!game) {
    const dir = here('../examples/junction/');
    const G = await loadGame((n) => readFileSync(dir + n, 'utf8'));
    const E = createEngine(G);
    const n = E.station(JSON.parse(readFileSync(dir + 'station.json', 'utf8')));
    game = { G, E, net: n, dir };
  }
  return game;
}
