// Imports a station from OpenStreetMap into a bundle:
//   node tools/import.mjs --name "Bologna Centrale" [--lat 44.506 --lon 11.343] [--radius 1500] [--reach 700] [--around 700] [--out x.json]
//   node tools/import.mjs --osm extract.json [--around-osm around.json] --lat .. --lon .. --name ..    (saved Overpass answers)
// --around asks for the station view's surroundings (buildings, roofs, roads; 0: none) in a second query.
// Without --lat/--lon it asks Overpass for the station by name first (two polite queries). It
// prints the bundle's data-quality report. Needs the network (in Docker: --network host).
import { readFileSync, writeFileSync } from 'node:fs';
import { overpass, stationSearchQuery, stationQuery, surroundingsQuery, stationsFrom } from '../src/osm.js';
import { buildStation } from '../src/bundle.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
let name = opt('name'); let lat = Number(opt('lat', NaN)); let lon = Number(opt('lon', NaN));
if (!Number.isFinite(lat)) {
  const found = stationsFrom(await overpass(stationSearchQuery(name)));
  if (!found.length) { console.error(`no station called ${name}`); process.exit(1); }
  ({ lat, lon } = found[0]); name = found[0].name;
  console.log(`found ${name} at ${lat}, ${lon}`);
}
const radius = Number(opt('radius', 1500));
const json = opt('osm') ? JSON.parse(readFileSync(opt('osm'), 'utf8')) : await overpass(stationQuery(lat, lon, radius), { onRetry: (i, w) => console.log(`busy, again in ${w / 1000} s`) });
const aroundR = Number(opt('around', 700));
let around = opt('around-osm') ? JSON.parse(readFileSync(opt('around-osm'), 'utf8')) : null;
if (!around && !opt('osm') && aroundR > 0) {
  await new Promise((r) => setTimeout(r, 3000));
  around = await overpass(surroundingsQuery(lat, lon, aroundR), { onRetry: (i, w) => console.log(`busy, again in ${w / 1000} s`) });
}
const id = opt('id', name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-'));
const b = buildStation(json, { id, name, lat, lon, radius, reach: Number(opt('reach', 650)), platformRadius: Number(opt('platform-radius', 450)), running: opt('running', 'left') }, { around });
const out = opt('out', `${id}.json`);
writeFileSync(out, JSON.stringify(b));
const q = b.quality;
console.log(`${out}: grade ${q.grade}; ${q.platforms} platforms (${q.platformsAuto} numbered by us), ${q.points} points (${q.pointsTagged} tagged), ${q.signals} signals (${q.signalsReal} from OSM), ${q.lines} lines`);
for (const L of b.lines) console.log(`  ${L.id} ${L.bearing}° ${L.portals.length} tracks: ${L.name}`);
for (const n of q.notes) console.log(`  note: ${n}`);
