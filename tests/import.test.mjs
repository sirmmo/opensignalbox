// The importer on saved extracts: the graph is one piece, switches have their three legs, the
// platforms are on tracks, the lines leave by portals, the bundle reports the data's quality.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOsm, refs, maxspeed, stationQuery, stationSearchQuery } from '../src/osm.js';
import { buildGraph } from '../src/graph.js';
import { buildStation } from '../src/bundle.js';
import { fixture, bundle, SPECS } from './helpers.mjs';

const IDS = ['san-ruffillo', 'pianoro', 'casalecchio'];

test('tags are read the way OpenRailwayMap writes them', () => {
  assert.deepEqual(refs('2;3'), ['2', '3']);
  assert.deepEqual(refs('16/17'), ['16', '17']);
  assert.deepEqual(refs('1-2'), ['1', '2']);
  assert.deepEqual(refs('4 Ovest'), ['4 Ovest']);
  assert.equal(maxspeed('60'), 60);
  assert.equal(maxspeed('30 mph'), 48);
  assert.equal(maxspeed('IT:urban'), null);
  assert.match(stationQuery(44.5, 11.3, 1500), /railway"~"\^\(rail\|platform\|platform_edge\)\$/);
  assert.match(stationQuery(44.5, 11.3, 1500), /rel\(bw\.t\)\["route"="railway"\]/);
  assert.match(stationSearchQuery('Bologna "Centrale"'), /Bologna Centrale/);
});

for (const id of IDS) {
  test(`${id}: one connected graph, switches with legs, platforms on tracks`, () => {
    const g = buildGraph(parseOsm(fixture(id)), SPECS[id]);
    // Connected.
    const start = g.vertices.keys().next().value;
    const seen = new Set([start]); const stack = [start];
    while (stack.length) {
      const v = g.vertices.get(stack.pop());
      for (const eid of v.legs) { const e = g.edges.get(eid); for (const w of [e.a, e.b]) if (!seen.has(w)) { seen.add(w); stack.push(w); } }
    }
    assert.equal(seen.size, g.vertices.size, 'every vertex reachable');
    // Edges and legs agree.
    for (const e of g.edges.values()) {
      assert.ok(g.vertices.get(e.a).legs.includes(e.id) && g.vertices.get(e.b).legs.includes(e.id));
      assert.ok(e.len > 0 && e.pts.length >= 2);
    }
    // Switches: three legs, a toe, a normal and a reverse leg, two ways through.
    for (const v of g.vertices.values()) {
      if (v.kind !== 'switch') continue;
      assert.equal(v.legs.length, 3);
      assert.deepEqual(new Set([v.toe, v.normal, v.reverse]), new Set([0, 1, 2]));
      assert.deepEqual(v.trans, [[v.toe, v.normal], [v.toe, v.reverse]]);
    }
    // Platforms: tracks between two ends, long enough.
    assert.ok(g.platforms.length >= 1);
    for (const p of g.platforms) {
      assert.ok(p.len >= 40, `${p.ref}: ${p.len} m`);
      assert.ok(p.edges.length >= 1 && p.edges.every((e) => g.edges.has(e)));
      const ends = p.edges.flatMap((eid) => [g.edges.get(eid).a, g.edges.get(eid).b]);
      for (const v of p.ends) assert.ok(ends.includes(v));
    }
    // Lines: portals at the edge of the area, each with one track out.
    assert.ok(g.lines.length >= 2);
    for (const L of g.lines) for (const pid of L.portals) assert.equal(g.vertices.get(pid).legs.length, 1);
  });
}

test('San Ruffillo: its four platforms, its junction, its lines', () => {
  const b = bundle('san-ruffillo');
  assert.deepEqual(b.platforms.map((p) => p.ref), ['1', '2', '3', '4']);
  assert.ok(b.quality.points >= 8);
  assert.equal(b.quality.grade, 'A');
  assert.ok(b.lines.some((L) => /alta velocit/.test(L.name)));
  assert.ok(b.lines.some((L) => /Bologna-Firenze/.test(L.name)));
  assert.ok(b.schematic.v && Object.keys(b.schematic.v).length === b.vertices.length);
  assert.equal(b.osm.licence, 'ODbL-1.0');
});

test('Pianoro: platforms numbered from their refs ("2;3" is two tracks)', () => {
  const b = bundle('pianoro');
  assert.deepEqual(b.platforms.map((p) => p.ref), ['1', '2', '3', '4']);
});

test('platforms named only for what they are ("Banchina binari 2 e 3") are the station\'s; another station\'s name is not', () => {
  const named = (names) => {
    const j = fixture('pianoro');
    for (const e of j.elements) if (e.type === 'way' && e.tags?.railway === 'platform') e.tags.name = names[e.tags.ref];
    return buildStation(j, SPECS.pianoro).platforms.map((p) => p.ref);
  };
  assert.deepEqual(named({ 1: 'Banchina binario 1', '2;3': 'Banchina binari 2 e 3', 4: 'Platform 4' }), ['1', '2', '3', '4']);
  assert.deepEqual(named({ 1: 'Banchina binario 1', '2;3': 'Rastignano', 4: 'Banchina binario 4' }), ['1', '4']);
});

test('Casalecchio: a platform without a ref is numbered by the game, and says so', () => {
  const b = bundle('casalecchio');
  assert.ok(b.platforms.length >= 1);
  assert.ok(b.quality.notes.some((n) => /numbered/.test(n)));
  assert.notEqual(b.quality.grade, 'A');
});
