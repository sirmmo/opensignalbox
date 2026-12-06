// From OpenStreetMap to a track graph: the station's tracks as vertices and edges in metres,
// switches with their legs, crossings and slips, the platforms on their tracks, the station area
// cut out of the network around them, and the "portals" where the lines leave it.
//
//   buildGraph(osm, spec) -> graph
//
// spec: { name, lat, lon, platformRadius (m, which platforms are the station's), reach (m, how far
// along the tracks from the platforms the station area goes), exclude (services left out, by
// default yard and spur), running ('left' | 'right', which track a double line uses each way),
// lines: [{ match, name, ... }] (names for the lines, overriding OSM's), drop (tag matches left
// out), dropNear ([[lat, lon, metres]]: tracks near a point left out), lightRail, groundLayers
// (layers read as the ground's: a terminus's tracks mapped a level down under a deck, not a
// station below ground) }
//
// A vertex: { id, x, y, kind: plain|switch|crossing|slip|junction|end, legs: [edge ids], trans:
// [[i, j], ...] (the legs a train may pass between), toe/normal/reverse (switches), tags, buffer,
// portal, platformEnd }. An edge: { id, a, b, pts: [[x, y], ...] from a to b, len, speed (km/h or
// null), service, usage, trackRef, name, layer, dir ('fwd' | 'back' | null: the one way trains run
// on it, from a to b or back), ways }. Synthetic vertices (cuts, platform ends, signals) have
// negative ids.
import { projection, length, splitAt, nearestOnLine, headingFrom, angleDiff, bearing, dist, simplify } from './geo.js';
import { maxspeed, refs as splitRefs } from './osm.js';

export class ImportError extends Error {}

const DEFAULT_SPEC = {
  platformRadius: 450, reach: 900, exclude: ['yard', 'spur'], pruneDeadEnds: true, running: 'left', lines: [], gauge: null,
  platformGap: 5.5, lineGap: 8, minPlatform: 40, approach: 2500, lineSpeed: 140,
};
// spec.lightRail: railway=light_rail tracks are the station's too (Berlin's and Hamburg's S-Bahn
// are mapped so), and so are their platforms.
const isRail = (t, spec = {}) => (t.railway === 'rail' || (spec.lightRail && t.railway === 'light_rail')) && !t['railway:preserved'] && t.usage !== 'tourism' && !dropped(t, spec);
const isPlatformTags = (t, spec = {}) => {
  if (dropped(t, spec)) return false;
  if (t.subway === 'yes' || t.tram === 'yes' || (t.light_rail === 'yes' && !(spec.lightRail && t.train !== 'no'))) return false;
  if (t.railway === 'platform' || t.railway === 'platform_edge') return true;
  return t.public_transport === 'platform' && (t.train === 'yes' || t.railway === 'platform');
};

/**
 * spec.drop: tracks and platforms left out of the station, as a list of tag matches ({ tag: value
 * or [values] or "~regex" }, every key matching): another railway's tunnel under a terminus (the
 * RER, the Elizabeth line), a level that is not the mainline station's. Without it nothing is.
 */
export function dropped(t, spec = {}) {
  for (const m of spec.drop || []) {
    if (Object.entries(m).every(([k, v]) => {
      const x = t[k];
      if (Array.isArray(v)) return v.map(String).includes(String(x));
      if (typeof v === 'string' && v.startsWith('~')) return x !== undefined && new RegExp(v.slice(1), 'i').test(String(x));
      return String(x) === String(v);
    })) return true;
  }
  return false;
}

/** The track graph of a station, from a parsed Overpass answer (see osm.js parseOsm). */
export function buildGraph(osm, specIn) {
  const spec = { ...DEFAULT_SPEC, ...specIn };
  const proj = projection(spec.lat, spec.lon);
  const P = (n) => proj.fwd(n.lat, n.lon);
  const notes = [];
  const g = { vertices: new Map(), edges: new Map(), nextV: -1, nextE: 0, proj, spec, notes };

  // --- Tracks: the rail ways, split into edges at every vertex ---------------------------------
  // spec.dropNear: [[lat, lon, metres], ...]: the tracks that come that near a point are left out
  // (a neighbouring terminus joined to this one's throat, Gare de l'Est beside Gare du Nord).
  const near = (spec.dropNear || []).map(([la, lo, r]) => [P({ lat: la, lon: lo }), r]);
  const nearDropped = (w) => near.length > 0 && w.nodes.some((n) => { const p = P(osm.nodes.get(n)); return near.some(([c, r]) => dist(p, c) < r); });
  const ways = [...osm.ways.values()].filter((w) => isRail(w.tags, spec) && w.nodes.length >= 2 && w.nodes.every((n) => osm.nodes.has(n)) && !nearDropped(w));
  if (!ways.length) throw new ImportError('no railway=rail tracks in the area');
  const uses = new Map();
  for (const w of ways) {
    w.nodes.forEach((n, i) => {
      const u = uses.get(n) || { ends: 0, mids: 0, ways: 0 };
      if (i === 0 || i === w.nodes.length - 1) u.ends++; else u.mids++;
      u.ways++;
      uses.set(n, u);
    });
  }
  const special = (t) => ['switch', 'railway_crossing', 'buffer_stop', 'derail', 'signal'].includes(t?.railway);
  const isVertex = (n) => {
    const u = uses.get(n);
    return u.ends > 0 || u.ways > 1 || special(osm.nodes.get(n).tags);
  };
  const vOf = (n) => {
    if (!g.vertices.has(n)) {
      const node = osm.nodes.get(n);
      const [x, y] = P(node);
      g.vertices.set(n, { id: n, x, y, kind: 'plain', legs: [], trans: [], tags: node.tags || {} });
    }
    return g.vertices.get(n);
  };
  for (const w of ways) {
    const t = w.tags;
    const pd = t['railway:preferred_direction'];
    const base = {
      speed: maxspeed(t.maxspeed), service: t.service || null, usage: t.usage || null, trackRef: t['railway:track_ref'] || null,
      name: t.name || null, ref: t.ref || null, layer: (spec.groundLayers || []).includes(Number.parseInt(t.layer || '0', 10)) ? 0 : Number.parseInt(t.layer || '0', 10) || 0, tunnel: t.tunnel === 'yes' || t.tunnel === 'building_passage',
      dir: pd === 'forward' ? 'fwd' : pd === 'backward' ? 'back' : null,
    };
    if (spec.lightRail && t.railway === 'light_rail') base.light = true;
    let start = 0;
    for (let i = 1; i < w.nodes.length; i++) {
      if (i === w.nodes.length - 1 || isVertex(w.nodes[i])) {
        const ns = w.nodes.slice(start, i + 1);
        if (ns[0] !== ns[ns.length - 1] || ns.length > 2) addEdge(g, vOf(ns[0]), vOf(ns[ns.length - 1]), ns.map((n) => P(osm.nodes.get(n))), { ...base, ways: [w.id], nodes: ns });
        start = i;
      }
    }
  }
  // Signals in OSM: which nodes are next to them along their way (their direction is the way's).
  for (const w of ways) {
    w.nodes.forEach((n, i) => {
      const v = g.vertices.get(n);
      if (v && v.tags.railway === 'signal') v.sigNext = { fwd: w.nodes[i + 1], back: w.nodes[i - 1] };
    });
  }
  contract(g);

  // --- Platforms ------------------------------------------------------------------------------
  const plats = findPlatforms(g, osm, spec, P);
  if (!plats.length) throw new ImportError('no platforms found next to the tracks near the station');
  g.platforms = plats;
  // --- The station area: as far as `reach` along the tracks from the platforms ----------------
  clip(g, spec);
  // Services left out (yards, spurs) go now, unless a platform stands on them: OSM sometimes
  // tags a station's own tracks as spurs.
  // Only dead ends are pruned, again and again, so spurs that join two tracks (or lead to a
  // platform) stay.
  const onPlatform = new Set(g.platforms.flatMap((p) => p.edges));
  const ends = new Set(g.platforms.flatMap((p) => p.ends));
  for (let again = true; again;) {
    again = false;
    for (const e of [...g.edges.values()]) {
      if (onPlatform.has(e.id)) continue;
      if (!(spec.pruneDeadEnds || spec.exclude.includes(e.service)) || (e.trackRef && !spec.pruneDeadEnds)) continue;
      const da = g.vertices.get(e.a).legs.length; const db = g.vertices.get(e.b).legs.length;
      const va = g.vertices.get(e.a); const vb = g.vertices.get(e.b);
      const yardPortal = ['yard', 'spur', 'siding'].includes(e.service);
      if ((da === 1 && !ends.has(e.a) && (!va.portal || yardPortal)) || (db === 1 && !ends.has(e.b) && (!vb.portal || yardPortal))) { removeEdge(g, e); again = true; }
    }
  }

  for (const v of [...g.vertices.values()]) if (!v.legs.length) g.vertices.delete(v.id);
  classify(g, osm);
  // Dead ends inside the area that are not marked are buffer stops (OSM often leaves them out).
  for (const v of g.vertices.values()) {
    if (v.kind === 'end' && !v.portal) v.buffer = true;
  }
  g.lines = findLines(g, osm, spec);
  return g;
}

export function addEdge(g, a, b, pts, attrs) {
  const e = { ...attrs, id: g.nextE++, a: a.id, b: b.id, pts, len: length(pts) };
  g.edges.set(e.id, e);
  a.legs.push(e.id);
  b.legs.push(e.id);
  return e;
}

function removeEdge(g, e) {
  g.edges.delete(e.id);
  for (const vid of [e.a, e.b]) {
    const v = g.vertices.get(vid);
    if (v) v.legs = v.legs.filter((x) => x !== e.id);
  }
}

export const other = (e, vid) => (e.a === vid ? e.b : e.a);
/** The edge's points read from vertex `vid` outwards. */
export const ptsFrom = (e, vid) => (e.a === vid ? e.pts : [...e.pts].reverse());

/** Merges edges through plain, untagged vertices where nothing changes, so edges are long. */
function contract(g) {
  for (const v of [...g.vertices.values()]) {
    if (v.legs.length !== 2 || special(v) || v.platformEnd || v.keep) continue;
    const [e1, e2] = v.legs.map((id) => g.edges.get(id));
    if (!e1 || !e2 || e1 === e2) continue;
    if (e1.trackRef !== e2.trackRef || e1.service !== e2.service || e1.speed !== e2.speed || e1.layer !== e2.layer || e1.dir !== e2.dir || e1.name !== e2.name || e1.light !== e2.light) continue;
    const a = g.vertices.get(other(e1, v.id)); const b = g.vertices.get(other(e2, v.id));
    if (a.id === b.id) continue;
    // e1 read towards v, then e2 read away from v; preferred directions must agree along the way.
    const p1 = [...ptsFrom(e1, a.id)]; const p2 = ptsFrom(e2, v.id);
    const d1 = e1.dir && (e1.a === a.id ? e1.dir : flip(e1.dir)); const d2 = e2.dir && (e2.a === v.id ? e2.dir : flip(e2.dir));
    if (d1 !== d2) continue;
    removeEdge(g, e1); removeEdge(g, e2);
    g.vertices.delete(v.id);
    const nodes = [...(e1.a === a.id ? e1.nodes : [...e1.nodes].reverse()), ...(e2.a === v.id ? e2.nodes : [...e2.nodes].reverse()).slice(1)];
    addEdge(g, a, b, [...p1, ...p2.slice(1)], { ...e1, id: undefined, a: undefined, b: undefined, dir: d1, ways: [...new Set([...e1.ways, ...e2.ways])], nodes });
  }
  function special(v) { return ['switch', 'railway_crossing', 'buffer_stop', 'derail', 'signal'].includes(v.tags?.railway); }
}
const flip = (d) => (d === 'fwd' ? 'back' : d === 'back' ? 'fwd' : d);

/** Splits edge e at `d` metres from its vertex a: returns the new vertex. */
export function splitEdge(g, e, d, extra = {}) {
  if (d <= 0.5) return g.vertices.get(e.a);
  if (d >= e.len - 0.5) return g.vertices.get(e.b);
  const [p1, p2] = splitAt(e.pts, d);
  const at = p1[p1.length - 1];
  const v = { id: g.nextV--, x: at[0], y: at[1], kind: 'plain', legs: [], trans: [], tags: {}, ...extra };
  g.vertices.set(v.id, v);
  const a = g.vertices.get(e.a); const b = g.vertices.get(e.b);
  removeEdge(g, e);
  const attrs = { ...e }; delete attrs.id; delete attrs.a; delete attrs.b; delete attrs.pts; delete attrs.len;
  const e1 = addEdge(g, a, v, p1, attrs);
  const e2 = addEdge(g, v, b, p2, attrs);
  // Keep the vertex's transitions in step (a plain vertex: its two legs).
  v.trans = [[0, 1]];
  for (const w of [a, b]) fixLegs(g, w, e.id, w === a ? e1.id : e2.id);
  g.onSplit?.(e.id, e1, e2);
  return v;
}

/** After an edge was replaced, keeps the vertex's leg order (its transitions refer to positions). */
function fixLegs(g, v, oldId, newId) {
  // removeEdge filtered the old id out and addEdge pushed the new one at the end; put it back in
  // the old one's place when the vertex had transitions computed already.
  if (!v.legOrder) return;
  const i = v.legOrder.indexOf(oldId);
  if (i < 0) return;
  v.legOrder[i] = newId;
  v.legs = v.legOrder.slice();
}

// ---------------------------------------------------------------------------------------------
// Platforms

function featureGeometry(osm, el, P) {
  // A way: its points (closed or not). A relation: the points of its outer ways.
  if (el.nodes) return { lines: [el.nodes.filter((n) => osm.nodes.has(n)).map((n) => P(osm.nodes.get(n)))], closed: el.nodes[0] === el.nodes[el.nodes.length - 1] };
  const lines = [];
  for (const m of el.members || []) {
    if (m.type !== 'way' || (m.role && m.role !== 'outer')) continue;
    const w = osm.ways.get(m.ref);
    if (w) lines.push(w.nodes.filter((n) => osm.nodes.has(n)).map((n) => P(osm.nodes.get(n))));
  }
  return { lines, closed: true };
}

const sample = (pts, step) => {
  const out = [];
  const L = length(pts);
  for (let d = 0; d <= L; d += step) {
    let s = 0;
    for (let i = 1; i < pts.length; i++) {
      const l = dist(pts[i - 1], pts[i]);
      if (s + l >= d) { const t = l ? (d - s) / l : 0; out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]); break; }
      s += l;
    }
  }
  if (pts.length) out.push(pts[pts.length - 1]);
  return out;
};

// Words that describe a platform rather than name a station, in the languages of the stations
// played most (and a few joining words); see genericName in findPlatforms.
const GENERIC_PLATFORM_WORDS = new Set(['banchina', 'banchine', 'binario', 'binari', 'marciapiede', 'marciapiedi', 'pensilina',
  'platform', 'platforms', 'track', 'tracks', 'island', 'side', 'bahnsteig', 'gleis', 'gleise', 'quai', 'quais', 'voie', 'voies',
  'anden', 'andenes', 'via', 'vias', 'nord', 'sud', 'est', 'ovest', 'north', 'south', 'east', 'west', 'lato', 'dei', 'del',
  'della', 'and', 'the', 'und', 'des']);
function findPlatforms(g, osm, spec, P) {
  // The station's own platforms: near its node, not in another stop area, not another station's.
  const centre = [0, 0];
  const stopAreas = [...osm.relations.values()].filter((r) => r.tags.public_transport === 'stop_area');
  const ours = new Set(); const theirs = new Set();
  const stationNodes = [...osm.nodes.values()].filter((n) => ['station', 'halt'].includes(n.tags?.railway));
  const me = stationNodes.filter((n) => dist(P(n), centre) < 400).sort((a, b) => dist(P(a), centre) - dist(P(b), centre))[0];
  const words = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const myWords = words(spec.name || me?.tags?.name);
  // A stop area is ours when it holds the station's node or has its name; another station's when
  // it has another name. Unnamed areas without the node say nothing.
  // A platform named only for what it is ("Banchina binari 2 e 3", "Platform 4", "Gleis 7") names
  // no other station: it is ours if it stands here.
  const genericName = (nm) => words(nm).every((w) => /^\d+[a-z]?$/.test(w) || GENERIC_PLATFORM_WORDS.has(w));
  const sameAs = (nm, mine) => { const w = words(nm); return w.length > 0 && mine.length > 0 && w.filter((x) => mine.includes(x)).length >= Math.min(w.length, mine.length); };
  // spec.aliases: other names the station goes by in OSM ("Gare Saint-Lazare" for Paris Saint-Lazare).
  const aliasWords = (spec.aliases || []).map(words);
  const sameName = (nm) => sameAs(nm, myWords) || aliasWords.some((a) => sameAs(nm, a));
  for (const r of stopAreas) {
    const hasMe = (me && r.members.some((m) => m.type === 'node' && m.ref === me.id)) || sameName(r.tags.name);
    const otherName = !hasMe && r.tags.name && !sameName(r.tags.name);
    for (const m of r.members) if (hasMe) ours.add(`${m.type}/${m.ref}`); else if (otherName) theirs.add(`${m.type}/${m.ref}`);
  }
  const features = [];
  for (const [type, map] of [['way', osm.ways], ['relation', osm.relations]]) {
    for (const el of map.values()) {
      if (!isPlatformTags(el.tags, spec)) continue;
      const key = `${type}/${el.id}`;
      if (theirs.has(key) && !ours.has(key)) continue;
      const nm = el.tags.name;
      if (!ours.has(key) && nm && myWords.length && !genericName(nm) && !words(nm).some((w) => myWords.includes(w))) continue;
      const geo = featureGeometry(osm, el, P);
      const pts = geo.lines.flat();
      if (pts.length < 2) continue;
      const c = pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length], [0, 0]);
      if (dist(c, centre) > spec.platformRadius) continue;
      const edgeKind = el.tags.railway === 'platform_edge';
      const rs = splitRefs(el.tags.ref ?? el.tags['railway:track_ref'] ?? el.tags.local_ref);
      features.push({ key, edgeKind, refs: rs, lines: geo.lines, closed: geo.closed && !edgeKind, name: nm || null, tags: el.tags, layer: el.tags.layer !== undefined ? (Number.parseInt(el.tags.layer, 10) || 0) : null });
    }
  }

  // Tracks alongside each feature: edges with most samples within the gap.
  const edges = [...g.edges.values()];
  const alongside = (f) => {
    const gap = f.edgeKind ? 3.5 : f.closed ? spec.platformGap - 1 : spec.platformGap + 1.5;
    const samples = f.lines.flatMap((l) => sample(l, 8));
    const hits = new Map();
    for (const s of samples) {
      for (const e of edges) {
        const n = nearestOnLine(s, e.pts);
        if (n.d <= gap) {
          const h = hits.get(e.id) || { n: 0, min: Infinity, max: -Infinity, d: 0, sides: 0 };
          h.n++; h.min = Math.min(h.min, n.at); h.max = Math.max(h.max, n.at); h.d += n.d;
          // Which side of the edge the platform is on (cross product with the edge's direction).
          const { p } = nearestOnLine(s, e.pts);
          const k = Math.max(1, Math.min(e.pts.length - 1, e.pts.findIndex((q) => dist(q, p) < 1e-6) + 1 || 1));
          const a = e.pts[k - 1]; const b = e.pts[k];
          h.sides += Math.sign((b[0] - a[0]) * (s[1] - a[1]) - (b[1] - a[1]) * (s[0] - a[0]));
          hits.set(e.id, h);
        }
      }
    }
    // Keep edges that run along the platform: enough samples, and long enough an overlap.
    const total = samples.length;
    const kept = [...hits.entries()].filter(([, h]) => h.n >= Math.max(2, Math.min(4, total * 0.2)) && h.max - h.min >= Math.min(30, spec.minPlatform)).map(([id, h]) => ({ id, ...h, d: h.d / h.n }));
    // spec.sameLayer: a platform on a level (its `layer`) takes the tracks on that level only, not
    // the ones under or over it (St Pancras's high-level platforms over the Thameslink box).
    if (spec.sameLayer && f.layer !== null) {
      const same = kept.filter((h) => (g.edges.get(h.id).layer || 0) === f.layer);
      if (same.length) return same;
    }
    return kept;
  };

  // Each ref gets a track: by railway:track_ref first, then platform edges, then the platform's sides.
  const byRef = new Map();   // ref -> { edges: Map(edgeId -> {min,max}), features: [] }
  const add = (ref, f, hit) => {
    const r = byRef.get(ref) || { ref, edges: new Map(), features: [], polys: [] };
    const prev = r.edges.get(hit.id);
    r.edges.set(hit.id, prev ? { min: Math.min(prev.min, hit.min), max: Math.max(prev.max, hit.max) } : { min: hit.min, max: hit.max });
    if (!r.features.includes(f.key)) { r.features.push(f.key); }
    byRef.set(ref, r);
  };
  const unassigned = [];
  const polys = [];
  for (const f of features) {
    if (!f.edgeKind) polys.push({ key: f.key, lines: f.lines, closed: f.closed, refs: f.refs, name: f.name });
    const hits = alongside(f);
    (g.debug ||= []).push({ key: f.key, refs: f.refs, hits: hits.map((h) => [h.id, g.edges.get(h.id).trackRef, h.n, Math.round(h.d * 10) / 10]) });
    if (!hits.length) continue;
    const used = new Set();
    // 1. Tracks tagged with one of the platform's refs (or any ref when the platform has none).
    for (const h of hits) {
      // (spec.trackRefs = false: the tracks' refs name lines, not platforms: Britain's "Up Fast".)
      const tr = spec.trackRefs === false ? null : g.edges.get(h.id).trackRef;
      // A track's own number is what trains call at (in Italy and in New York alike): it wins
      // over the platform's refs, which may number the platform rather than its tracks.
      if (tr) { add(tr, f, h); used.add(h.id); }
    }
    // Edges joined to a track already claimed by a ref take the same ref (one track, several ways).
    for (let grew = true; grew;) {
      grew = false;
      for (const h of hits) {
        if (used.has(h.id)) continue;
        const e = g.edges.get(h.id);
        for (const r of byRef.values()) {
          if (!r.features.includes(f.key)) continue;
          if ([...r.edges.keys()].some((id) => { const o = g.edges.get(id); return o && (o.a === e.a || o.a === e.b || o.b === e.a || o.b === e.b) && Math.abs(h.d - (hits.find((x) => x.id === id)?.d ?? h.d)) < 2.5; })) { add(r.ref, f, h); used.add(h.id); grew = true; break; }
        }
      }
    }
    const left = hits.filter((h) => !used.has(h.id));
    const refsLeft = f.refs.filter((r) => !byRef.has(r) || ![...byRef.get(r).edges.keys()].some((id) => hits.find((h) => h.id === id)));
    if (!left.length || !refsLeft.length) { if (left.length && !f.refs.length) unassigned.push({ f, hits: left }); continue; }
    // 2. One ref, or a platform edge: the nearest track(s) of one line.
    if (refsLeft.length === 1) {
      const groups = groupParallel(g, left);
      const best = groups.sort((a, b) => a.d - b.d)[0];
      for (const h of best.hits) add(refsLeft[0], f, h);
      continue;
    }
    // 3. Several refs: the tracks on each side, matched in the order the station counts them.
    const groups = groupParallel(g, left).sort((a, b) => a.side - b.side);
    refsLeft.sort((a, b) => (Number.parseFloat(a) || 0) - (Number.parseFloat(b) || 0) || a.localeCompare(b));
    if (groups.length === refsLeft.length) groups.forEach((gr, i) => { for (const h of gr.hits) add(refsLeft[i], f, h); gr.ref = refsLeft[i]; });
    else if (groups.length) for (const h of groups[0].hits) add(refsLeft[0], f, h);
  }
  // Platforms with no refs at all: numbered here, in order across the station.
  let auto = 0;
  for (const { f, hits } of unassigned) {
    for (const gr of groupParallel(g, hits)) {
      if ([...byRef.values()].some((r) => gr.hits.some((h) => r.edges.has(h.id)))) continue;
      let ref;
      do { ref = String(++auto); } while (byRef.has(ref));
      for (const h of gr.hits) add(ref, f, h);
      byRef.get(ref).auto = true;
    }
  }
  const nAuto = [...byRef.values()].filter((r) => r.auto).length;
  if (nAuto) g.notes.push(`platforms without refs in OSM were numbered by OpenSignalbox (${nAuto})`);
  const out = [];
  for (const r of byRef.values()) {
    const p = platformTrack(g, r, spec);
    if (p) out.push(p);
  }
  // Later cuts may have split earlier platforms' edges: their edges again, end to end.
  for (const p of out) p.edges = pathBetween(g, p.ends[0], p.ends[1], p.len + 60) || [];
  // The same track claimed by two refs (an island drawn twice): keep the longer claim.
  out.sort((a, b) => b.len - a.len);
  const taken = new Set();
  const kept = [];
  for (const p of out) {
    if (!p.edges.length) continue;
    if (p.edges.some((id) => taken.has(id))) { g.notes.push(`platform ${p.ref} shares its track with another platform and was left out`); continue; }
    p.edges.forEach((id) => taken.add(id));
    kept.push(p);
  }
  kept.sort((a, b) => cmpRef(a.ref, b.ref));
  g.platformPolys = polys;
  // spec.platformRefs: a regex the station's platform numbers match; a track whose own ref names
  // something else (a crossover's "J0004" running along a platform) is not a platform.
  if (spec.platformRefs) {
    const re = new RegExp(spec.platformRefs);
    const out2 = kept.filter((p) => re.test(p.ref));
    if (out2.length < kept.length) g.notes.push(`${kept.length - out2.length} tracks named otherwise than the platforms left out (${kept.filter((p) => !re.test(p.ref)).map((p) => p.ref).join(', ')})`);
    return out2;
  }
  return kept;
}

export const cmpRef = (a, b) => (Number.parseFloat(a) || 0) - (Number.parseFloat(b) || 0) || String(a).localeCompare(String(b));

/** Hits grouped into lines of track: edges that join each other end to end. */
function groupParallel(g, hits) {
  const groups = [];
  for (const h of hits) {
    const e = g.edges.get(h.id);
    const gr = groups.find((x) => x.hits.some((y) => { const f = g.edges.get(y.id); return f.a === e.a || f.a === e.b || f.b === e.a || f.b === e.b; }));
    if (gr) { gr.hits.push(h); gr.d = Math.min(gr.d, h.d); gr.side += h.sides; } else groups.push({ hits: [h], d: h.d, side: h.sides });
  }
  // Order across: by the signed side relative to the station's main axis.
  return groups;
}

/** Cuts a platform's track at the platform's two ends; returns the platform. */
function platformTrack(g, r, spec) {
  // The chain of edges: walk from one claimed edge through vertices of degree 2 to the others.
  const ids = [...r.edges.keys()].filter((id) => g.edges.has(id));
  if (!ids.length) { g.notes.push(`platform ${r.ref}: its track was split away`); return null; }
  // Order the claimed edges into a path.
  let chain = orderChain(g, ids);
  // Not one path: the track may be cut into short pieces between them (signals a few metres
  // apart, a bridge), too short to be seen along the platform. Plain track of up to 60 m between
  // two claimed pieces is the same track. (Only then: a chain found whole is kept as it was.)
  if (chain && chain.length < ids.length) {
    const set = new Set(ids);
    for (let grew = true; grew;) {
      grew = false;
      for (const id of [...set]) {
        const e = g.edges.get(id);
        for (const v0 of [e.a, e.b]) {
          let v = v0; let prev = id; const walked = []; let len = 0;
          while (len < 60) {
            const vx = g.vertices.get(v);
            if (!vx || vx.legs.length !== 2) break;
            const nx = vx.legs.find((x) => x !== prev);
            if (nx === undefined) break;
            if (set.has(nx)) { if (walked.length) { for (const x of walked) { set.add(x); r.edges.set(x, { min: 0, max: g.edges.get(x).len }); } grew = true; } break; }
            const ne = g.edges.get(nx);
            walked.push(nx); len += ne.len; prev = nx; v = other(ne, v);
          }
        }
      }
    }
    if (set.size > ids.length) { const all = [...set]; const c2 = orderChain(g, all); if (c2 && c2.length === all.length) chain = c2; }
  }
  if (!chain) { g.notes.push(`platform ${r.ref}: its track is not one line, left out`); return null; }
  // Positions along the chain of the platform's two ends.
  let s = 0; let lo = Infinity; let hi = -Infinity;
  for (const { id, fwd } of chain) {
    const e = g.edges.get(id);
    const c = r.edges.get(id);
    const a0 = fwd ? c.min : e.len - c.max; const a1 = fwd ? c.max : e.len - c.min;
    lo = Math.min(lo, s + a0); hi = Math.max(hi, s + a1);
    s += e.len;
  }
  lo = Math.max(0, lo - 4); hi = Math.min(s, hi + 4);
  if (hi - lo < spec.minPlatform) { g.notes.push(`platform ${r.ref}: only ${Math.round(hi - lo)} m along its track, left out`); return null; }
  // Split at lo and hi (from the chain's start vertex).
  const startV = chain[0].fwd ? g.edges.get(chain[0].id).a : g.edges.get(chain[0].id).b;
  // The far end first; then the near one, on the chain as it is after the first cut.
  const vHi = cutAlongChain(g, chain, hi, { platformEnd: r.ref });
  const upTo = startV === vHi.id ? [] : pathBetween(g, startV, vHi.id, s + 5);
  if (!upTo) { g.notes.push(`platform ${r.ref}: its track could not be cut`); return null; }
  const chain2 = [];
  let at = startV;
  for (const id of upTo) { const e = g.edges.get(id); chain2.push({ id, fwd: e.a === at }); at = other(e, at); }
  const vLo = cutAlongChain(g, chain2, lo, { platformEnd: r.ref });
  // The platform's edges: the path from vLo to vHi.
  const path = pathBetween(g, vLo.id, vHi.id, hi - lo + 5);
  if (!path) { g.notes.push(`platform ${r.ref}: no path between its ends`); return null; }
  return { ref: r.ref, ends: [vLo.id, vHi.id], edges: path, len: Math.round(hi - lo), auto: !!r.auto, features: r.features };
}

function orderChain(g, ids) {
  const set = new Set(ids);
  // Find an end: an edge with a vertex not shared with another claimed edge... or go through
  // unclaimed degree-2 gaps of up to 60 m.
  const neighbours = (e, vid) => g.vertices.get(vid).legs.filter((x) => x !== e.id);
  const start = ids.find((id) => {
    const e = g.edges.get(id);
    return [e.a, e.b].some((v) => !neighbours(e, v).some((x) => set.has(x)));
  }) ?? ids[0];
  const e0 = g.edges.get(start);
  const endV = !neighbours(e0, e0.a).some((x) => set.has(x)) ? e0.a : e0.b;
  const chain = [];
  let vid = endV; let eid = start; const seen = new Set();
  while (eid !== undefined && !seen.has(eid)) {
    seen.add(eid);
    const e = g.edges.get(eid);
    chain.push({ id: eid, fwd: e.a === vid });
    vid = other(e, vid);
    const next = neighbours(e, vid).filter((x) => set.has(x) && !seen.has(x));
    eid = next.length === 1 ? next[0] : undefined;
  }
  return chain.length === ids.length ? chain : chain.length ? chain : null;
}

function cutAlongChain(g, chain, d, extra) {
  let s = 0;
  for (const { id, fwd } of chain) {
    const e = g.edges.get(id);
    if (!e) continue;
    if (s + e.len >= d - 0.01) {
      const local = fwd ? d - s : e.len - (d - s);
      const v = splitEdge(g, e, local, extra);
      Object.assign(v, extra);
      v.keep = true;
      return v;
    }
    s += e.len;
  }
  const last = chain[chain.length - 1];
  const e = g.edges.get(last.id);
  const v = g.vertices.get(last.fwd ? e.b : e.a);
  Object.assign(v, extra); v.keep = true;
  return v;
}

function rebuildChain(g, startV, maxEdges, maxLen) {
  const chain = [];
  let vid = startV; let prev = null; let s = 0;
  for (let i = 0; i < maxEdges && s < maxLen + 1; i++) {
    const v = g.vertices.get(vid);
    const cand = v.legs.filter((x) => x !== prev);
    if (!cand.length) break;
    // Continue straight: the leg most opposite the one we came from.
    let next = cand[0];
    if (prev !== null && cand.length > 1) {
      const pe = g.edges.get(prev);
      const hin = headingFrom(ptsFrom(pe, vid));
      next = cand.map((id) => { const h = headingFrom(ptsFrom(g.edges.get(id), vid)); return [id, h[0] * hin[0] + h[1] * hin[1]]; }).sort((a, b) => a[1] - b[1])[0][0];
    }
    const e = g.edges.get(next);
    chain.push({ id: next, fwd: e.a === vid });
    s += e.len;
    vid = other(e, vid); prev = next;
  }
  return chain;
}

/** The shortest path of edges between two vertices (Dijkstra), within maxLen. */
export function pathBetween(g, from, to, maxLen = Infinity) {
  const dists = new Map([[from, 0]]); const prev = new Map();
  const queue = [[0, from]];
  while (queue.length) {
    queue.sort((a, b) => a[0] - b[0]);
    const [d, v] = queue.shift();
    if (v === to) break;
    if (d > (dists.get(v) ?? Infinity) || d > maxLen) continue;
    for (const eid of g.vertices.get(v).legs) {
      const e = g.edges.get(eid);
      const w = other(e, v); const nd = d + e.len;
      if (nd < (dists.get(w) ?? Infinity)) { dists.set(w, nd); prev.set(w, eid); queue.push([nd, w]); }
    }
  }
  if (!prev.has(to) && from !== to) return null;
  const out = [];
  let v = to;
  while (v !== from) { const eid = prev.get(v); out.unshift(eid); v = other(g.edges.get(eid), v); }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The station area

function clip(g, spec) {
  // Distances along the tracks from the platforms.
  const d = new Map();
  const queue = [];
  for (const p of g.platforms) {
    for (const eid of p.edges) {
      const e = g.edges.get(eid);
      for (const v of [e.a, e.b]) if (!d.has(v)) { d.set(v, 0); queue.push([0, v]); }
    }
  }
  while (queue.length) {
    queue.sort((a, b) => a[0] - b[0]);
    const [dv, v] = queue.shift();
    if (dv > (d.get(v) ?? Infinity)) continue;
    for (const eid of g.vertices.get(v).legs) {
      const e = g.edges.get(eid);
      const w = other(e, v); const nd = dv + e.len;
      if (nd < (d.get(w) ?? Infinity) && nd < spec.reach * 3) { d.set(w, nd); queue.push([nd, w]); }
    }
  }
  const reach = spec.reach;
  for (const e of [...g.edges.values()]) {
    const da = d.get(e.a) ?? Infinity; const db = d.get(e.b) ?? Infinity;
    if (da > reach && db > reach) { removeEdge(g, e); continue; }
    if (da <= reach && db > reach) cutPortal(g, e, e.a, reach - da);
    else if (db <= reach && da > reach) cutPortal(g, e, e.b, reach - db);
  }
  // Only what is connected to the platforms; vertices left without edges go.
  const keep = new Set();
  const stack = g.platforms.flatMap((p) => p.ends);
  while (stack.length) {
    const v = stack.pop();
    if (keep.has(v)) continue;
    keep.add(v);
    for (const eid of g.vertices.get(v).legs) stack.push(other(g.edges.get(eid), v));
  }
  for (const e of [...g.edges.values()]) if (!keep.has(e.a)) removeEdge(g, e);
  for (const v of [...g.vertices.values()]) if (!keep.has(v.id) || !v.legs.length) g.vertices.delete(v.id);
}

function cutPortal(g, e, inside, d) {
  // Keep the part of `e` within `d` metres of vertex `inside`; the cut is a portal.
  const from = e.a === inside ? d : e.len - d;
  if (d < 1) {
    // The vertex itself is at the edge of the area: the whole edge goes, the vertex is a portal.
    removeEdge(g, e);
    const v = g.vertices.get(inside);
    if (v.legs.length === 1) v.portal = true;
    return;
  }
  const v = splitEdge(g, e, from);
  v.portal = true; v.keep = true;
  const outer = g.vertices.get(v.legs.map((id) => g.edges.get(id)).map((x) => other(x, v.id)).find((x) => x !== inside) ?? null);
  const outEdge = v.legs.map((id) => g.edges.get(id)).find((x) => other(x, v.id) !== inside);
  if (outEdge) removeEdge(g, outEdge);
  if (outer && !outer.legs.length) g.vertices.delete(outer.id);
}

// ---------------------------------------------------------------------------------------------
// Switches, crossings, slips: which legs a train may pass between

function classify(g, osm) {
  for (const v of g.vertices.values()) {
    const n = v.legs.length;
    v.legOrder = v.legs.slice();
    const heads = v.legs.map((id) => headingFrom(ptsFrom(g.edges.get(id), v.id), 20));
    const ang = (i, j) => Math.acos(Math.max(-1, Math.min(1, heads[i][0] * heads[j][0] + heads[i][1] * heads[j][1]))) * 180 / Math.PI;
    v.trans = []; delete v.toe; delete v.normal; delete v.reverse;
    if (n === 1) { v.kind = 'end'; v.buffer = v.tags.railway === 'buffer_stop' || v.tags.railway === 'derail'; continue; }
    if (n === 2) { v.kind = 'plain'; v.trans = [[0, 1]]; continue; }
    if (n === 3) {
      // The toe is the leg facing away from the other two; the normal leg is the straighter one.
      let best = null;
      for (let t = 0; t < 3; t++) {
        const [a, b] = [0, 1, 2].filter((x) => x !== t);
        const score = ang(a, b) + (180 - ang(t, a)) + (180 - ang(t, b));
        if (!best || score < best.score) best = { score, t, a, b };
      }
      const straight = ang(best.t, best.a) >= ang(best.t, best.b) ? best.a : best.b;
      v.kind = 'switch'; v.toe = best.t; v.normal = straight; v.reverse = straight === best.a ? best.b : best.a;
      v.trans = [[v.toe, v.normal], [v.toe, v.reverse]];
      if (ang(v.normal, v.reverse) > 60) g.notes.push(`vertex ${v.id}: a three-way junction that does not look like a switch`);
      continue;
    }
    // Four legs or more: through pairs are the most opposite legs; slips also connect across.
    const pairs = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) pairs.push([i, j, ang(i, j)]);
    pairs.sort((a, b) => b[2] - a[2]);
    const used = new Set();
    for (const [i, j, a] of pairs) {
      if (used.has(i) || used.has(j) || a < 120) continue;
      used.add(i); used.add(j); v.trans.push([i, j]);
    }
    const slip = /slip/.test(v.tags['railway:switch'] || '');
    if (slip) {
      for (const [i, j, a] of pairs) if (a >= 140 && !v.trans.some(([x, y]) => (x === i && y === j) || (x === j && y === i))) v.trans.push([i, j]);
      v.kind = 'slip';
    } else v.kind = n === 4 ? 'crossing' : 'junction';
    if (n > 4) g.notes.push(`vertex ${v.id}: ${n} tracks meet in one point`);
  }
}

// ---------------------------------------------------------------------------------------------
// The lines at the edges of the area

function findLines(g, osm, spec) {
  const portals = [...g.vertices.values()].filter((v) => v.portal);
  const relNames = new Map();   // way id -> [names]
  for (const r of osm.relations.values()) {
    if (r.tags.route !== 'railway') continue;
    const nm = r.tags.name || r.tags.ref;
    if (!nm) continue;
    for (const m of r.members) if (m.type === 'way') { const l = relNames.get(m.ref) || []; l.push(nm); relNames.set(m.ref, l); }
  }
  const info = portals.map((v) => {
    const e = g.edges.get(v.legs[0]);
    const inner = ptsFrom(e, v.id);
    const h = headingFrom(inner, 40);
    const out = [-h[0], -h[1]];          // outwards
    const names = e.ways.flatMap((w) => relNames.get(w) || []);
    return { v, e, out, brg: bearing([0, 0], out), names, wayName: e.name };
  });
  // Portals on the same OSM lines, near each other and heading the same way, are one line.
  // A spec line matching tracks by their own refs ({ match: { track: "regex" } }) gathers those
  // portals into a line of its own, whatever OSM's line names say (a throat of many tracks).
  const byTrack = (spec.lines || []).map((o, i) => (o.match?.track ? [new RegExp(o.match.track), i] : null)).filter(Boolean);
  const trackKey = (p) => { const hit = byTrack.find(([re]) => re.test(p.e.trackRef || '')); return hit ? `#track${hit[1]}` : null; };
  // Light rail (an S-Bahn beside the main line, spec.lightRail) is always a line of its own.
  const key = (p) => (p.e.light ? 'light_rail:' : '') + (trackKey(p) || [...new Set(p.names)].sort().join('|') || p.wayName || '');
  const groups = [];
  for (const p of info) {
    const gr = groups.find((x) => x.members.some((q) => key(q) === key(p) && dist([q.v.x, q.v.y], [p.v.x, p.v.y]) < 250 && angleDiff(q.brg, p.brg) < 35));
    if (gr) gr.members.push(p); else groups.push({ members: [p] });
  }
  const compass = (b) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8];
  const lines = groups.map((gr, i) => {
    const count = new Map();
    for (const m of gr.members) for (const n of new Set(m.names)) count.set(n, (count.get(n) || 0) + 1);
    const best = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]?.[0];
    const brg = gr.members.reduce((s, m) => s + m.brg, 0) / gr.members.length;
    const x = gr.members.reduce((s, m) => s + m.v.x, 0) / gr.members.length;
    const y = gr.members.reduce((s, m) => s + m.v.y, 0) / gr.members.length;
    return { id: `L${i + 1}`, light: gr.members.some((m) => m.e.light) || undefined, trackRefs: [...new Set(gr.members.map((m) => m.e.trackRef).filter(Boolean))], name: best || gr.members.find((m) => m.wayName)?.wayName || compass(brg), osmNames: [...count.keys()], bearing: Math.round(brg), compass: compass(brg), x, y, portals: gr.members.map((m) => m.v.id), members: gr.members };
  });
  // Names given by the spec: { match: "text in an OSM name" | { bearing: [a, b] } | { near: [lat, lon] } | { id }, dest, name }.
  for (const o of spec.lines || []) {
    for (const L of lines.filter((x) => matchLine(x, o.match, g) && !x.named)) {
      if (o.dest) L.dest = o.dest;
      if (o.name) L.name = o.name;
      if (o.speed) L.speedSpec = o.speed;
      L.named = true;
    }
  }
  // Lines with the same destination, near each other and heading the same way, are one line
  // (the two tracks of a double line often carry different OSM relations).
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const A = lines[i]; const B = lines[j];
      if (!A.dest || A.dest !== B.dest || angleDiff(A.bearing, B.bearing) > 45 || dist([A.x, A.y], [B.x, B.y]) > 500 || !!A.light !== !!B.light) continue;
      A.members.push(...B.members); A.portals.push(...B.portals);
      A.x = A.members.reduce((s, m) => s + m.v.x, 0) / A.members.length; A.y = A.members.reduce((s, m) => s + m.v.y, 0) / A.members.length;
      lines.splice(j, 1); j--;
    }
  }
  lines.forEach((L, i) => { L.id = `L${i + 1}`; delete L.named; });
  // Which way each track of a line runs: tagged, or by the side of the road trains keep to.
  for (const L of lines) {
    const ux = L.members[0].out;
    const perp = (m) => -(m.v.x - L.x) * ux[1] + (m.v.y - L.y) * ux[0];   // > 0: to the left looking outwards
    const sorted = [...L.members].sort((a, b) => perp(a) - perp(b));
    for (const m of L.members) {
      const e = m.e;
      let dir = null;
      // spec.trackDir: { out: regex, in: regex } on the tracks' own refs (France's D… and R…, "départ"
      // and "retour"), when the station's tracks say which way they run better than their side
      // (and than their preferred direction, sometimes drawn the wrong way).
      const td = spec.trackDir;
      if (td && e.trackRef && td.out && new RegExp(td.out).test(e.trackRef)) dir = 'out';
      else if (td && e.trackRef && td.in && new RegExp(td.in).test(e.trackRef)) dir = 'in';
      else if (e.dir) {
        const towardsPortal = (e.b === m.v.id) === (e.dir === 'fwd');
        dir = towardsPortal ? 'out' : 'in';
      } else if (L.members.length >= 2) {
        const k = sorted.indexOf(m); const n = sorted.length;
        const leftSide = k >= n / 2 && !(n % 2 === 1 && k === (n - 1) / 2);
        const rightSide = k < (n - 1) / 2;
        if (spec.running === 'left') dir = leftSide ? 'out' : rightSide ? 'in' : 'both';
        else dir = rightSide ? 'out' : leftSide ? 'in' : 'both';
      } else dir = 'both';
      g.vertices.get(m.v.id).portalDir = dir;
      g.vertices.get(m.v.id).line = L.id;
    }
    // Speed on the line: the fastest tagged on its tracks at the edge, or the spec's.
    L.speed = L.speedSpec || Math.max(...L.members.map((m) => m.e.speed || 0)) || spec.lineSpeed;
    delete L.speedSpec;
    delete L.members;
    delete L.trackRefs;
  }
  return lines;
}

function matchLine(L, m, g) {
  if (!m) return false;
  if (typeof m === 'string') return L.osmNames.some((n) => n.includes(m)) || L.name.includes(m);
  // Every key given must match: name (in an OSM line name), bearing [a, b], compass, near [lat, lon], id.
  if (m.name && !(L.osmNames.some((n) => n.includes(m.name)) || L.name.includes(m.name))) return false;
  if (m.bearing) { const [a, b] = m.bearing; if (!(a <= b ? L.bearing >= a && L.bearing <= b : L.bearing >= a || L.bearing <= b)) return false; }
  if (m.compass && L.compass !== m.compass) return false;
  if (m.near) { const [x, y] = g.proj.fwd(m.near[0], m.near[1]); if (dist([x, y], [L.x, L.y]) >= (m.radius || 150)) return false; }
  if (m.id && L.id !== m.id) return false;
  if (m.track && !(L.trackRefs || []).some((t) => new RegExp(m.track).test(t))) return false;
  if (m.light !== undefined && !!L.light !== !!m.light) return false;
  return true;
}

export { simplify };
