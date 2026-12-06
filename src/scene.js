// The station view's scene: what a bird's eye sees of a station, taken from OpenStreetMap and kept
// small in the bundle (bundle.scene), for src/station.js to draw: the platforms' areas with their
// numbers and roofs, the station buildings, the canopies and train sheds, the buildings around,
// the roads and squares in front (faintly), and the levels below ground, each one drawn as a
// cutaway band of its own beside the station.
//
//   buildScene(osm, around, g, sch) -> scene
//
// osm: the parsed track answer (osm.js parseOsm); around: the parsed surroundings (or the same
// answer, when one query asked for both); g: the track graph (graph.js); sch: the panel's diagram
// (for the station's axis). Everything is clipped to the station: the platforms' area along the
// axis and a margin around it, and a corridor along the tracks kept in the bundle. Coordinates are
// metres east and north of the bundle's centre, flat arrays [x0, y0, x1, y1, ...], rounded to
// a decimetre for platforms and roofs and to a metre for the rest.
//
// The tags read: building=*, building:part=*, roof:shape, building:levels, layer, level, location,
// covered, man_made=canopy, amenity=shelter, highway=* (+ area=yes), area:highway=*, place=square,
// railway=platform and public_transport=platform areas (+ ref, covered, layer, level), and the
// tracks' tunnel, covered and layer (read by graph.js).
// OSM data is (c) OpenStreetMap contributors, ODbL 1.0.
import { simplify, dist, nearestOnSegment } from './geo.js';
import { levelsOf } from './schematic.js';
import { refs as splitRefs } from './osm.js';
import { dropped } from './graph.js';

export const SCENE_VERSION = 1;
const r1 = (v) => Math.round(v * 10) / 10;
const r0 = (v) => Math.round(v);
const flatten = (pts, r) => pts.flatMap(([x, y]) => [r(x), r(y)]);

const ROAD_CLASS = { motorway: 0, trunk: 0, primary: 0, secondary: 1, tertiary: 1, unclassified: 2, residential: 2, living_street: 3, pedestrian: 3, service: 3 };
const ROAD_WIDTH = [14, 11, 8, 5];

/** A number from a tag ("-1", "1;2" -> 1), or the default. */
const num = (v, d = 0) => { const n = Number.parseFloat(String(v ?? '').split(';')[0]); return Number.isFinite(n) ? n : d; };

export function buildScene(osm, around, g, sch, opts = {}) {
  const proj = g.proj;
  const P = (n) => proj.fwd(n.lat, n.lon);
  const ang = sch?.angle ?? 0;
  const c = Math.cos(ang); const s = Math.sin(ang);
  const toAxis = ([x, y]) => [x * c + y * s, -x * s + y * c];
  const edges = [...g.edges.values()];
  const platEdges = new Set(g.platforms.flatMap((p) => p.edges));

  // The clip: the platforms' extent along the axis and across, with margins, and a corridor along
  // every track kept (a grid of cells the tracks pass through).
  let ax0 = Infinity; let ax1 = -Infinity; let ay0 = Infinity; let ay1 = -Infinity;
  for (const e of edges) {
    if (!platEdges.has(e.id)) continue;
    for (const p of e.pts) { const [u, v] = toAxis(p); ax0 = Math.min(ax0, u); ax1 = Math.max(ax1, u); ay0 = Math.min(ay0, v); ay1 = Math.max(ay1, v); }
  }
  const mAlong = opts.marginAlong ?? 220; const mAcross = opts.marginAcross ?? 140;
  const inBox = (p) => { const [u, v] = toAxis(p); return u >= ax0 - mAlong && u <= ax1 + mAlong && v >= ay0 - mAcross && v <= ay1 + mAcross; };
  const CELL = 40; const corridor = new Set();
  const key = (x, y) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
  for (const e of edges) for (let i = 0; i < e.pts.length; i++) {
    const a = e.pts[i]; const b = e.pts[i + 1] || a;
    const n = Math.max(1, Math.ceil(dist(a, b) / (CELL / 2)));
    for (let k = 0; k <= n; k++) { const x = a[0] + (b[0] - a[0]) * k / n; const y = a[1] + (b[1] - a[1]) * k / n; for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) corridor.add(key(x + dx * CELL, y + dy * CELL)); }
  }
  const inClip = (p) => inBox(p) || corridor.has(key(p[0], p[1]));

  const geom = (src, w) => {
    const pts = [];
    for (const n of w.nodes) { const node = src.nodes.get(n) || osm.nodes.get(n); if (node) pts.push(P(node)); }
    return pts;
  };
  const outers = (src, rel) => {
    // A multipolygon's outer rings, its ways joined end to end.
    const ways = rel.members.filter((m) => m.type === 'way' && (!m.role || m.role === 'outer')).map((m) => src.ways.get(m.ref)).filter(Boolean).map((w) => w.nodes.slice());
    const rings = [];
    while (ways.length) {
      let ring = ways.shift();
      for (let grew = true; grew && ring[0] !== ring[ring.length - 1];) {
        grew = false;
        for (let i = 0; i < ways.length; i++) {
          const w = ways[i];
          if (w[0] === ring[ring.length - 1]) ring = ring.concat(w.slice(1));
          else if (w[w.length - 1] === ring[ring.length - 1]) ring = ring.concat(w.slice(0, -1).reverse());
          else continue;
          ways.splice(i, 1); grew = true; break;
        }
      }
      rings.push(ring);
    }
    return rings.map((r) => geom(src, { nodes: r }));
  };
  const closed = (w) => w.nodes.length > 3 && w.nodes[0] === w.nodes[w.nodes.length - 1];
  const centroid = (pts) => pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length], [0, 0]);
  const area = (pts) => { let A = 0; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) A += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]); return Math.abs(A) / 2; };
  const keepPoly = (pts) => pts.length >= 3 && pts.some(inClip);

  // The levels below ground (see schematic.js levelsOf), and where each one's band is drawn.
  const { levels, band } = levelsOf(g);
  const out = { v: SCENE_VERSION, angle: Math.round(ang * 1e6) / 1e6, platforms: [], buildings: [], roofs: [], roads: [], squares: [], levels: [], covered: [] };

  // --- Platforms: their areas (and the ones mapped as a line, drawn as a strip) ---------------
  const seen = new Set();
  const platformOf = new Map();   // feature key -> the platform refs the graph matched to it (an island: two)
  for (const p of g.platforms) for (const k of p.features || []) { const l = platformOf.get(k) || []; if (!l.includes(p.ref)) l.push(p.ref); platformOf.set(k, l); }
  const levelOfRef = new Map();
  for (const p of g.platforms) levelOfRef.set(p.ref, band.get(p.edges[0]) ?? levels[0] ?? 0);
  for (const [type, map] of [['way', osm.ways], ['relation', osm.relations]]) {
    for (const el of map.values()) {
      const t = el.tags;
      if (!(t.railway === 'platform' || (t.public_transport === 'platform' && (t.train === 'yes' || t.railway === 'platform')))) continue;
      if (t.subway === 'yes' || t.tram === 'yes' || (t.light_rail === 'yes' && !g.spec?.lightRail)) continue;
      if (dropped(t, g.spec)) continue;
      const k = `${type}/${el.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const rings = type === 'way' ? [geom(osm, el)] : outers(osm, el);
      const ref = platformOf.get(k);
      for (const pts of rings) {
        if (pts.length < 2 || !pts.some(inClip)) continue;
        // Only the station's own platforms (matched by the graph) and the unmatched ones next to its tracks.
        if (ref === undefined && !pts.some(inBox)) continue;
        const o = {};
        const isClosed = type === 'relation' || closed(el);
        if (isClosed) o.p = flatten(simplify(pts, 0.3), r1); else o.w = flatten(simplify(pts, 0.3), r1);
        const rs = ref !== undefined ? ref : splitRefs(t.ref);
        if (rs.length) o.ref = rs.join(';');
        if (t.covered === 'yes' || t.covered === 'partial') o.cov = 1;
        const lv = ref !== undefined ? levelOfRef.get(ref[0]) : Math.min(0, num(t.layer));
        if (lv) o.lv = lv;
        out.platforms.push(o);
      }
    }
  }

  // --- Buildings, roofs, canopies -------------------------------------------------------------
  const src = around || osm;
  const bseen = new Set();
  const addBuilding = (el, pts, t, isRel) => {
    if (!keepPoly(pts)) return;
    const layer = num(t.layer); const under = t.location === 'underground' || layer < 0 || t['building:levels:underground'] && !t['building:levels'] && layer < 0;
    const roofish = t.building === 'roof' || t.building === 'canopy' || t.man_made === 'canopy' || t.amenity === 'shelter' || t['building:part'] === 'roof' || t['building:part'] === 'canopy' || (t['building:part'] && /^(flat|skillion|gabled|round|arched|barrel|dome)$/.test(t['roof:shape'] || '') && num(t['min_level'] ?? t['building:min_level'], 0) > 0);
    const station = t.building === 'train_station' || (t.railway === 'station' && !isRel) || t.public_transport === 'station' && t.building;
    if (under && !station) return;     // a cellar: not seen from above
    const o = { p: flatten(simplify(pts, roofish ? 0.4 : 0.8), roofish ? r1 : r0) };
    if (o.p.length < 6) return;
    if (t.building === 'train_station' || station) o.k = 's';
    else if (t.amenity === 'shelter') o.k = 'h';
    else if (roofish) o.k = 'r';
    else if (t['building:part']) o.k = 'p';
    const lv = num(t['building:levels'], 0);
    if (lv) o.h = Math.min(60, Math.round(lv));
    if (layer < 0) o.lv = layer;
    if (t.name && o.k === 's' && area(pts) > 800) o.n = t.name;
    if (roofish) {
      // Over the platforms or the tracks: a canopy or a train shed, drawn above the trains.
      const shape = t['roof:shape'];
      if (shape) o.rs = shape;
      out.roofs.push(o);
    } else out.buildings.push(o);
  };
  for (const map of [src.ways, src === osm ? null : osm.ways]) {
    if (!map) continue;
    for (const w of map.values()) {
      const t = w.tags;
      if (!(t.building || t['building:part'] || t.man_made === 'canopy' || t.amenity === 'shelter')) continue;
      if (!closed(w) || bseen.has(w.id)) continue;
      bseen.add(w.id);
      if (t.railway === 'platform' || t.public_transport === 'platform') continue;
      addBuilding(w, geom(src, w), t, false);
    }
  }
  for (const r of src.relations.values()) {
    if (!r.tags.building || r.tags.type !== 'multipolygon') continue;
    for (const pts of outers(src, r)) addBuilding(r, pts, r.tags, true);
  }
  // Big buildings first (drawn first), so the small ones and the parts lie on top.
  const byArea = (a, b) => area(chunk(b.p)) - area(chunk(a.p));
  out.buildings.sort(byArea); out.roofs.sort(byArea);

  // --- Roads and squares, faint -----------------------------------------------------------------
  for (const w of src.ways.values()) {
    const t = w.tags;
    const isArea = t['area:highway'] || t.place === 'square' || (t.highway && t.area === 'yes');
    if (isArea) {
      if (!closed(w)) continue;
      const pts = geom(src, w);
      if (!keepPoly(pts)) continue;
      out.squares.push({ p: flatten(simplify(pts, 1), r0), k: t.place === 'square' || t.highway === 'pedestrian' || /footway|pedestrian/.test(t['area:highway'] || '') ? 'f' : 'r' });
      continue;
    }
    const cls = ROAD_CLASS[t.highway];
    if (cls === undefined) continue;
    if (t.highway === 'service' && /parking_aisle|drive-through/.test(t.service || '')) continue;
    if (t.tunnel === 'yes' || num(t.layer) < 0) continue;
    const pts = geom(src, w);
    // Keep the runs of the road inside the clip.
    let run = [];
    const flush = () => { if (run.length >= 2) out.roads.push({ w: flatten(simplify(run, 1), r0), c: cls, ...(t.bridge === 'yes' ? { b: 1 } : {}) }); run = []; };
    for (const p of pts) { if (inClip(p)) run.push(p); else { if (run.length) run.push(p); flush(); } }
    flush();
  }
  for (const r of src.relations.values()) {
    if (r.tags.place !== 'square') continue;
    for (const pts of outers(src, r)) if (keepPoly(pts)) out.squares.push({ p: flatten(simplify(pts, 1), r0), k: 'f' });
  }

  // --- Tracks under a roof, in a tunnel ---------------------------------------------------------
  for (const e of edges) {
    const t = e.ways.map((w) => osm.ways.get(w)?.tags || {});
    if (t.some((x) => x.covered === 'yes')) out.covered.push(e.id);
  }

  // --- The levels below the main one: each a band beside the station, shifted across the axis --
  if (levels.length > 1) {
    let floor = Infinity;
    for (const e of edges) if (!band.has(e.id)) for (const p of e.pts) floor = Math.min(floor, toAxis(p)[1]);
    for (const L of levels.slice(1)) {
      const ids = edges.filter((e) => band.get(e.id) === L).map((e) => e.id);
      if (!ids.length) continue;
      let top = -Infinity; let bot = Infinity; let x0 = Infinity; let x1 = -Infinity;
      for (const id of ids) for (const p of g.edges.get(id).pts) { const [u, v] = toAxis(p); top = Math.max(top, v); bot = Math.min(bot, v); x0 = Math.min(x0, u); x1 = Math.max(x1, u); }
      const gap = opts.levelGap ?? 70;
      const d = floor - gap - top;                 // across the axis (negative: down)
      // The shift in map coordinates: d along the axis' normal.
      const dx = -s * d; const dy = c * d;
      out.levels.push({ layer: L, edges: ids, shift: [r1(dx), r1(dy)], band: [r1(x0 - 40), r1(bot + d - 30), r1(x1 + 40), r1(top + d + 30)] });
      floor = bot + d;
    }
  }
  return out;
}

const chunk = (f) => { const o = []; for (let i = 0; i + 1 < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; };
export { chunk as pairs };

/** Is a point within `d` metres of a polyline (flat array)? */
export function nearFlat(p, f, d) {
  for (let i = 2; i + 1 < f.length; i += 2) if (nearestOnSegment(p, [f[i - 2], f[i - 1]], [f[i], f[i + 1]]).d <= d) return true;
  return false;
}
