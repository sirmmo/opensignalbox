// The importer's and the timetable's options for big stations elsewhere in Europe, on a small
// made-up station (two main tracks and an S-Bahn pair mapped as light rail, as in Berlin): light
// rail taken in, tracks and platforms left out by tag or by place, lines gathered by the tracks'
// own refs and their directions read from them, platform numbers checked, other names for the
// station, layers read as the ground; GTFS trains sorted into kinds, by platforms and by the
// stops around; and the second set of rules (a train in its destination track releases its route).
import test from 'node:test';
import assert from 'node:assert/strict';
import { stationQuery } from '../src/osm.js';
import { buildStation } from '../src/bundle.js';
import { makeNetwork } from '../src/network.js';
import { parseGtfs, gtfsTrains } from '../src/gtfs.js';
import { loadGame, createEngine } from '../src/index.js';

// A station at 50° N, 10° E: tracks "1" and "2" (with crossovers at both ends) along a platform
// "1;2"; 30 m north, light rail tracks "15" and "16" along a platform "15;16"; 2 km of line each way.
const LAT = 50; const LON = 10;
const ll = (x, y) => ({ lat: LAT + y / 111320, lon: LON + x / (111320 * Math.cos(LAT * Math.PI / 180)) });
function station(opts = {}) {
  const els = []; let nid = 1; let wid = 1;
  const node = (x, y, tags) => { const id = nid++; els.push({ type: 'node', id, ...ll(x, y), ...(tags ? { tags } : {}) }); return id; };
  const way = (nodes, tags) => { const id = wid++; els.push({ type: 'way', id, nodes, tags }); return id; };
  const xs = [-1000, -600, -300, -100, 100, 300, 600, 1000];
  const track = (y, ref, rail, extra = {}) => xs.map((x) => node(x, y));
  const A = track(0); const B = track(4.5); const C = track(30); const D = track(34.5);
  way(A, { railway: 'rail', 'railway:track_ref': '1', usage: 'main', ...(opts.layerA ? { layer: String(opts.layerA) } : {}) });
  way(B, { railway: 'rail', 'railway:track_ref': '2', usage: 'main' });
  way(C, { railway: 'light_rail', 'railway:track_ref': '15' });
  way(D, { railway: 'light_rail', 'railway:track_ref': '16' });
  // Crossovers 1-2 and 15-16, east and west of the platforms.
  for (const [P, Q] of [[A, B], [C, D]]) { way([P[2], Q[1]], { railway: 'rail', service: 'crossover', ...(P === C ? { railway: 'light_rail' } : {}) }); way([P[5], Q[6]], { railway: P === C ? 'light_rail' : 'rail', service: 'crossover' }); }
  const plat = (y0, y1, ref, name, extra = {}) => { const ns = [node(-100, y0), node(100, y0), node(100, y1), node(-100, y1)]; return way([...ns, ns[0]], { railway: 'platform', public_transport: 'platform', train: 'yes', ref, name, ...extra }); };
  const p12 = plat(1.0, 3.5, '1;2', 'Bahnsteig 1/2');
  const p1516 = plat(31, 33.5, '15;16', 'Bahnsteig 15/16', { light_rail: 'yes' });
  const st = node(0, 15, { railway: 'station', name: 'Teststadt Hbf' });
  if (opts.otherArea) els.push({ type: 'relation', id: 1, tags: { public_transport: 'stop_area', name: 'Teststadt Mitte' }, members: [{ type: 'way', ref: p12, role: 'platform' }, { type: 'way', ref: p1516, role: 'platform' }] });
  void st;
  return { elements: els };
}
const SPEC = { id: 'test', name: 'Teststadt Hbf', lat: LAT, lon: LON, reach: 700, platformRadius: 300, running: 'right' };
const build = (spec = {}, opts = {}) => buildStation(station(opts), { ...SPEC, ...spec });
const refsOf = (b) => b.platforms.map((p) => p.ref).sort();

test('light rail: left out by default, taken in (as lines of its own) when asked', () => {
  assert.deepEqual(refsOf(build()), ['1', '2']);
  const b = build({ lightRail: true });
  assert.deepEqual(refsOf(b), ['1', '15', '16', '2']);
  assert.equal(b.lines.length, 4, 'the main lines and the light rail\'s, each way');
  assert.equal(b.lines.filter((L) => L.light).length, 2);
  assert.match(stationQuery(LAT, LON, 1500, { lightRail: true }), /rail\|light_rail\|platform/);
  assert.doesNotMatch(stationQuery(LAT, LON, 1500), /light_rail/);
});

test('without the new options a bundle is what it was: the options empty change nothing', () => {
  const a = build();
  const b = build({ drop: [], dropNear: [], groundLayers: [], aliases: [], lightRail: false });
  assert.deepEqual(b, a);
});

test('tracks and platforms left out by tag, by place, by their numbers', () => {
  assert.deepEqual(refsOf(build({ lightRail: true, drop: [{ railway: 'light_rail' }] })), ['1', '2']);
  assert.deepEqual(refsOf(build({ lightRail: true, drop: [{ 'railway:track_ref': '~^1[56]$' }] })), ['1', '2']);
  const near = ll(100, 32);
  assert.deepEqual(refsOf(build({ lightRail: true, dropNear: [[near.lat, near.lon, 10]] })), ['1', '2']);
  const b = build({ lightRail: true, platformRefs: '^[12]$' });
  assert.deepEqual(refsOf(b), ['1', '2']);
  assert.ok(b.quality.notes.some((n) => /15/.test(n)), 'and the bundle says so');
});

test('lines gathered by the tracks\' refs, their directions read from the refs', () => {
  const b = build({ lines: [{ match: { track: '^1$', bearing: [60, 120] }, dest: 'East, track 1' }] });
  const L = b.lines.find((x) => x.dest === 'East, track 1');
  assert.ok(L, b.lines.map((x) => x.name).join(', '));
  assert.equal(L.portals.length, 1);
  // Right-hand running would say otherwise for one of them; the refs win.
  const c = build({ trackDir: { out: '^1$', in: '^2$' } });
  const V = new Map(c.vertices.map((v) => [v.id, v]));
  for (const v of c.vertices.filter((x) => x.portal)) {
    const e = c.edges.find((x) => x.a === v.id || x.b === v.id);
    assert.equal(v.portalDir, e.trackRef === '1' ? 'out' : 'in', `${e.trackRef}`);
  }
  void V;
});

test('another name for the station, and layers read as the ground', () => {
  assert.throws(() => build({}, { otherArea: true }), /no platforms/);
  assert.deepEqual(refsOf(build({ aliases: ['Teststadt Mitte'] }, { otherArea: true })), ['1', '2']);
  const under = build({}, { layerA: -1 });
  assert.ok(under.edges.some((e) => e.layer === -1));
  const ground = build({ groundLayers: [-1] }, { layerA: -1 });
  assert.ok(ground.edges.every((e) => !e.layer));
});

// A feed at the made-up station: S-Bahn, a regional train and a coach; platforms in stops.txt.
const FEED = {
  'agency.txt': 'agency_id,agency_name\nS,S-Bahn Teststadt\nR,Regio\n',
  'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon,parent_station,platform_code\n'
    + `HBF,Teststadt Hbf,${LAT},${LON},,\nHBF1,Teststadt Hbf Gl. 1,${LAT},${LON},HBF,1\nHBF15,Teststadt Hbf,${LAT},${LON},HBF,15\nHBF16,Teststadt Hbf,${LAT},${LON},HBF,16\n`
    + `W,Weststadt,${LAT},${LON - 0.2},,\nO,Oststadt,${LAT},${LON + 0.2},,\nWF,Westflughafen,${LAT + 0.01},${LON - 0.3},,\n`,
  'routes.txt': 'route_id,agency_id,route_short_name,route_type\nS5,S,S5,2\nRE1,R,RE1,2\nBUS,R,SEV,3\n',
  'trips.txt': 'route_id,service_id,trip_id\nS5,D,s1\nRE1,D,r1\nBUS,D,b1\nRE1,D,r2\nRE1,D,r3\n',
  'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\n'
    + 's1,08:00:00,08:00:00,W,1\ns1,08:05:00,08:06:00,HBF15,2\ns1,08:10:00,08:10:00,O,3\n'
    + 'r1,08:00:00,08:00:00,O,1\nr1,08:10:00,08:12:00,HBF1,2\nr1,08:20:00,08:20:00,W,3\n'
    + 'b1,08:00:00,08:00:00,W,1\nb1,08:10:00,08:10:00,HBF,2\nb1,08:20:00,08:20:00,O,3\n'
    + 'r2,08:00:00,08:00:00,WF,1\nr2,08:30:00,08:30:00,HBF1,2\n'
    + 'r3,08:45:00,08:45:00,HBF1,1\nr3,09:00:00,09:00:00,O,2\n',
  'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nD,1,1,1,1,1,1,1,20260101,20271231\n',
};

test('GTFS: kinds, platforms from the stops, lines by the stops around, numbers by route', () => {
  const b = build({ lightRail: true, lines: [
    { match: { light: true, bearing: [60, 120] }, dest: 'S-Bahn Ost' }, { match: { light: true, bearing: [240, 300] }, dest: 'S-Bahn West' },
    { match: { bearing: [60, 120] }, dest: 'Oststadt' }, { match: { bearing: [240, 300] }, dest: 'Weststadt' }] });
  const n = makeNetwork(b, { approach: 1500 });
  const id = (dest) => n.lines.find((L) => L.dest === dest).id;
  const kinds = [
    { match: '\\|3\\|', skip: true },
    { match: '^S-Bahn', cat: 'SUB', brand: 'S-Bahn', lines: ['S-Bahn Ost', 'S-Bahn West'] },
    { match: '.', cat: 'REG', brand: 'RE', lines: ['Oststadt', 'Weststadt'] },
  ];
  const tt = gtfsTrains(parseGtfs(FEED), { stops: ['HBF'], date: '20261216', net: n, centre: [LAT, LON], kinds, platforms: true, number: 'route', via: [{ end: 'flughafen', line: 'Oststadt' }] });
  assert.equal(tt.length, 4, 'the coach is not a train');
  const s = tt.find((t) => t.brand === 'S-Bahn');
  assert.equal(s.cat, 'SUB'); assert.deepEqual(s.plat, ['15']);
  assert.equal(s.from, id('S-Bahn West')); assert.equal(s.to, id('S-Bahn Ost'));
  assert.equal(s.num, 'S5 0806');
  const r = tt.find((t) => t.num === 'RE1 0812');
  assert.equal(r.from, id('Oststadt')); assert.equal(r.to, id('Weststadt')); assert.deepEqual(r.plat, ['1']);
  // A train whose first stop matches a `via` (by where it starts) comes by that line, whatever its bearing.
  const f = tt.find((t) => t.num === 'RE1 0830');
  assert.equal(f.from, id('Oststadt'));
  // It turns back as the train that leaves from its platform later, by a line the platform reaches.
  assert.equal(f.next, tt.find((t) => t.num === 'RE1 0845').id);
});

test('rules 2: a train standing in its destination track releases its route', async () => {
  const b = build();
  const G = await loadGame((n) => { if (n === 'game.toml') return 'id = "t"\nname = "t"\n'; throw new Error('ENOENT'); });
  const E = createEngine(G);
  const n = E.station(b);
  const west = n.lines.find((L) => L.bearing > 200).id; const east = n.lines.find((L) => L.bearing < 200).id;
  const day = { id: 't', start: 8 * 3600, end: 9 * 3600, flags: {} };
  const one = [{ id: 'x', num: '1', cat: 'REG', from: west, to: east, arr: 8 * 3600 + 300, dep: 8 * 3600 + 1200, dwell: 900, plat: ['1'], origin: 'W', dest: 'Hbf', stop: true, conn: [] }];
  const routesAt = (rules) => {
    const st = E.newShift(n, { seed: 'r', day, timetable: one, plan: rules ? { services: [], rules } : undefined });
    st.auto = true;
    // Until the train has stood at its platform a minute.
    for (let i = 0; i < 1500 && !(st.trains[0]?.state === 'dwell' && st.t - st.trains[0].arrT > 60); i++) E.run(n, st, 1);
    assert.equal(st.trains[0].state, 'dwell');
    return Object.keys(st.il.routes).length;
  };
  assert.ok(routesAt(null) >= 1, 'the first rules keep the route while the train stands in it');
  assert.equal(routesAt(2), 0, 'the second release it');
});
