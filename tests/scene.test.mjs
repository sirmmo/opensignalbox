// The station view's data: the surroundings asked of Overpass (buildings and their parts, roofs and
// canopies, roads and squares), read into the bundle's scene, clipped to the station and small;
// the levels below ground as bands; and the track network untouched by any of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stationQuery, surroundingsQuery } from '../src/osm.js';
import { buildStation } from '../src/bundle.js';
import { fixture, bundle, SPECS } from './helpers.mjs';

test('the surroundings query asks for buildings, their parts, roofs, roads and squares', () => {
  const q = surroundingsQuery(44.46, 11.37, 600);
  for (const k of ['way["building"]', 'relation["building"]["type"="multipolygon"]', 'way["building:part"]', 'way["man_made"="canopy"]', 'way["area:highway"]', 'way["place"="square"]', 'way["highway"~']) assert.ok(q.includes(k), k);
  assert.match(q, /\(around:600,44\.46,11\.37\)/);
  // The station query takes them too (one query, for the sandbox), and without them is unchanged.
  assert.ok(stationQuery(44.46, 11.37, 1500, { around: 500 }).includes('way["building:part"](around:500,44.46,11.37)'));
  assert.ok(!stationQuery(44.46, 11.37, 1500).includes('building:part'));
});

// A small invented answer around San Ruffillo's centre, in the tags OSM uses: a station building,
// a canopy over a platform (building=roof), a building part with a roof shape, a cellar (not seen
// from above), a house far away (clipped), a road, a square, a shelter.
function around(spec) {
  const els = []; let nid = 9e9;
  const P = (dx, dy) => ({ lat: spec.lat + dy / 111320, lon: spec.lon + dx / (111320 * Math.cos(spec.lat * Math.PI / 180)) });
  const way = (id, pts, tags, closed = true) => {
    const ids = pts.map(([x, y]) => { const n = { type: 'node', id: ++nid, ...P(x, y) }; els.push(n); return n.id; });
    if (closed) ids.push(ids[0]);
    els.push({ type: 'way', id, nodes: ids, tags });
  };
  const box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  way(1, box(-30, 30, 60, 16), { building: 'train_station', name: 'Bologna San Ruffillo', 'building:levels': '2' });
  way(2, box(-60, -6, 120, 8), { building: 'roof', layer: '1' });
  way(3, box(-10, 50, 20, 10), { 'building:part': 'yes', 'roof:shape': 'gabled', 'building:levels': '3' });
  way(4, box(30, 60, 10, 10), { building: 'yes', location: 'underground', layer: '-1' });
  way(5, box(4000, 4000, 20, 20), { building: 'house' });
  way(6, [[-150, 80], [0, 82], [150, 84]], { highway: 'secondary', name: 'Via Toscana' }, false);
  way(7, box(-30, 70, 60, 20), { place: 'square', name: 'Piazza' });
  way(8, box(70, 10, 6, 3), { amenity: 'shelter', shelter_type: 'public_transport' });
  way(9, box(-40, 100, 15, 12), { building: 'apartments', 'building:levels': '5' });
  return { elements: els };
}

test('a bundle carries its scene: platforms, buildings, roofs, roads, squares, clipped and classified', () => {
  const spec = SPECS['san-ruffillo'];
  const plain = bundle('san-ruffillo');
  const b = buildStation(fixture('san-ruffillo'), spec, { around: around(spec) });
  const sc = b.scene;
  assert.equal(sc.v, 1);
  assert.ok(Math.abs(sc.angle - b.schematic.angle) < 1e-6);
  assert.ok(sc.platforms.length >= 2, 'the platforms, as areas or lines');
  assert.ok(sc.platforms.every((o) => (o.p || o.w).length >= 4));
  assert.ok(sc.platforms.some((o) => o.ref), 'numbered from the graph');
  const st = sc.buildings.filter((o) => o.k === 's');
  assert.ok(st.some((o) => o.n === 'Bologna San Ruffillo' && o.h === 2), 'the station building, named, with its levels');
  assert.ok(sc.roofs.some((o) => !o.k || o.k === 'r'), 'the canopy over the platform is a roof');
  assert.ok(sc.roofs.some((o) => o.k === 'h'), 'the shelter');
  assert.ok(sc.buildings.some((o) => o.k === 'p' && o.h === 3), 'a building part');
  assert.ok(sc.buildings.some((o) => o.h === 5), 'a house nearby');
  assert.ok(!sc.buildings.some((o) => o.p.some((v) => Math.abs(v) > 2000)), 'nothing far away');
  assert.ok(!sc.buildings.some((o) => o.p[0] > 25 && o.p[0] < 45 && o.p[1] > 55 && o.p[1] < 75), 'no cellars');
  assert.ok(sc.roads.some((o) => o.c === 1 && o.w.length >= 4), 'the road, as a secondary one');
  assert.ok(sc.squares.some((o) => o.k === 'f'), 'the square');
  assert.deepEqual(sc.levels, [], 'one level');
  // Small: under 60 KB for a whole station with its surroundings.
  assert.ok(JSON.stringify(sc).length < 60 * 1024);
  // The network the shifts run on is the same with or without the surroundings.
  for (const k of ['vertices', 'edges', 'platforms', 'signals', 'lines']) assert.deepEqual(b[k], plain[k], k);
});

test('without the surroundings, the scene has the platforms and the station buildings of the track answer', () => {
  const b = bundle('pianoro');
  assert.ok(b.scene.platforms.length >= 2);
  assert.deepEqual(b.scene.roads, []);
  assert.ok(Array.isArray(b.scene.covered) && Array.isArray(b.scene.roofs));
});
