// A station bundle: everything a shift needs from OpenStreetMap, built once (by a game's builder,
// or live in the sandbox) and kept as plain JSON: the track graph, the platforms, the signals
// (real and inferred), the lines, the panel's diagram, the map's geometry, and a report on the
// quality of the data. A bundle is a database derived from OSM: it is (c) OpenStreetMap
// contributors and, like OSM, under the Open Database Licence (ODbL 1.0).
import { parseOsm, ATTRIBUTION } from './osm.js';
import { buildGraph, cmpRef } from './graph.js';
import { placeSignals } from './signals.js';
import { schematic } from './schematic.js';
import { simplify } from './geo.js';
import { buildScene } from './scene.js';

export const FORMAT = 'opensignalbox-station/1';
const r1 = (v) => Math.round(v * 10) / 10;

/**
 * A bundle from an Overpass answer (JSON) and a spec ({ id, name, lat, lon, reach, ... }, see
 * graph.js). opts.around: the answer to surroundingsQuery (osm.js), for the station view's
 * buildings, roofs and roads (bundle.scene, see scene.js); without it the scene has what the
 * track answer holds (the platforms, the station buildings, and the surroundings when stationQuery
 * asked for them with its `around` option).
 */
export function buildStation(json, spec, opts = {}) {
  const osm = parseOsm(json);
  const g = buildGraph(osm, spec);
  const signals = placeSignals(g, spec.signals || {});
  const sch = schematic(g, spec.schematic || {});
  const vertices = [...g.vertices.values()].map((v) => {
    const o = { id: v.id, x: r1(v.x), y: r1(v.y), kind: v.kind, legs: v.legs, trans: v.trans };
    if (v.kind === 'switch') { o.toe = v.toe; o.normal = v.normal; o.reverse = v.reverse; }
    if (v.buffer) o.buffer = true;
    if (v.portal) { o.portal = true; o.portalDir = v.portalDir; o.line = v.line; }
    if (v.platformEnd !== undefined) o.platformEnd = v.platformEnd;
    if (v.tags?.railway === 'switch' || v.tags?.railway === 'railway_crossing') o.tagged = true;
    if (v.tags?.['railway:switch']) o.switchType = v.tags['railway:switch'];
    if (v.tags?.ref) o.ref = v.tags.ref;
    if (v.id > 0) o.osm = v.id;
    return o;
  });
  const edges = [...g.edges.values()].map((e) => {
    const o = { id: e.id, a: e.a, b: e.b, pts: simplify(e.pts, 0.4).map(([x, y]) => [r1(x), r1(y)]), len: r1(e.len) };
    for (const k of ['speed', 'service', 'usage', 'trackRef', 'name', 'ref', 'dir']) if (e[k] !== null && e[k] !== undefined) o[k] = e[k];
    if (e.layer) o.layer = e.layer;
    if (e.tunnel) o.tunnel = true;
    o.ways = e.ways;
    return o;
  });
  const platforms = g.platforms.map((p) => ({ ref: p.ref, ends: p.ends, edges: p.edges, len: p.len, auto: p.auto || undefined }));
  platforms.sort((a, b) => cmpRef(a.ref, b.ref));
  const lines = g.lines.map((L) => {
    const o = { ...L };
    delete o.match;
    o.x = r1(L.x); o.y = r1(L.y);
    return o;
  });
  // The map: the station's own tracks, platforms and buildings, simplified.
  const P = (n) => g.proj.fwd(n.lat, n.lon);
  const polys = (g.platformPolys || []).flatMap((p) => p.lines.map((l) => simplify(l, 0.5).map(([x, y]) => [r1(x), r1(y)])));
  const buildings = [];
  for (const w of osm.ways.values()) {
    if (w.tags.building !== 'train_station' && !(w.tags.railway === 'station' && w.nodes[0] === w.nodes[w.nodes.length - 1])) continue;
    const pts = w.nodes.filter((n) => osm.nodes.has(n)).map((n) => P(osm.nodes.get(n)));
    if (pts.length > 2) buildings.push(simplify(pts, 1).map(([x, y]) => [r1(x), r1(y)]));
  }
  const scene = buildScene(osm, opts.around ? parseOsm(opts.around) : null, g, sch, spec.scene || {});
  const real = signals.filter((s) => s.real).length;
  const quality = {
    platforms: platforms.length,
    platformsAuto: platforms.filter((p) => p.auto).length,
    trackRefs: edges.filter((e) => e.trackRef).length,
    points: vertices.filter((v) => v.kind === 'switch' || v.kind === 'slip' || v.kind === 'crossing').length,
    pointsTagged: vertices.filter((v) => (v.kind === 'switch' || v.kind === 'slip' || v.kind === 'crossing') && v.tagged).length,
    signals: signals.length, signalsReal: real, signalsInferred: signals.length - real,
    lines: lines.length, portals: vertices.filter((v) => v.portal).length,
    notes: g.notes,
  };
  quality.grade = grade(quality);
  return {
    format: FORMAT, id: spec.id, name: spec.name, country: spec.country || null, running: spec.running || 'left',
    centre: [spec.lat, spec.lon],
    osm: { attribution: ATTRIBUTION, licence: 'ODbL-1.0', timestamp: osm.timestamp, radius: spec.radius || null, reach: spec.reach || null },
    vertices, edges, platforms, signals: signals.map((s) => {
      const o = { id: s.id, name: s.name, v: s.v, from: s.from, toward: s.toward, kind: s.kind };
      for (const k of ['real', 'osm', 'platform', 'line', 'portal', 'points', 'fn']) if (s[k] !== undefined && s[k] !== null) o[k] = s[k];
      return o;
    }),
    lines, schematic: sch, map: { platforms: polys, buildings }, scene, quality,
  };
}

/** A rough grade of how playable OSM's data made the station: A (good) to D (thin). */
export function grade(q) {
  let s = 0;
  if (q.platforms >= 2) s += 2;
  if (q.platformsAuto === 0) s += 1;
  if (q.points >= 2) s += 2;
  if (q.lines >= 2) s += 1;
  if (q.trackRefs > 0) s += 1;
  if (q.notes.length <= 2) s += 1;
  return s >= 7 ? 'A' : s >= 5 ? 'B' : s >= 3 ? 'C' : 'D';
}
