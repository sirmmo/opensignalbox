// A station at run time: the bundle (src/bundle.js) read back into vertices and edges, with the
// lines' approaches added (a virtual edge out of every portal, as long as a block section, where
// trains come in from the line and leave to it), the track sections (track circuits), the points,
// and every route between signals (src/interlocking.js). Read-only during a shift: the moving
// parts (point positions, locks, trains) live in the state.
import { routesOf } from './interlocking.js';

export const DEFAULT_SPEEDS = { main: 90, siding: 30, crossover: 40, yard: 20, spur: 20, line: 140, diverging: 30 };

/** The network of a station bundle. opts: { approach (m), speeds }. */
export function makeNetwork(bundle, opts = {}) {
  const speeds = { ...DEFAULT_SPEEDS, ...(opts.speeds || {}) };
  const approach = opts.approach || 2500;
  const V = new Map(); const E = new Map();
  for (const v of bundle.vertices) V.set(v.id, { ...v, legs: v.legs.slice(), trans: v.trans.map((t) => t.slice()) });
  for (const e of bundle.edges) E.set(e.id, { ...e });
  const lines = bundle.lines.map((L) => ({ ...L, portals: L.portals.slice() }));
  const net = { id: bundle.id, name: bundle.name, V, E, lines, platforms: bundle.platforms.map((p) => ({ ...p })), signals: bundle.signals.map((s) => ({ ...s })), speeds, bundle };

  // Line approaches: a straight virtual edge out of each portal, on the bearing of the track.
  let vid = Math.min(0, ...V.keys()) - 1;
  let eid = Math.max(0, ...E.keys()) + 1;
  for (const L of lines) {
    for (const pid of L.portals) {
      const p = V.get(pid);
      if (!p || p.legs.length !== 1) continue;
      const inner = E.get(p.legs[0]);
      const q = inner.a === pid ? inner.pts[Math.min(1, inner.pts.length - 1)] : inner.pts[Math.max(0, inner.pts.length - 2)];
      let dx = p.x - q[0]; let dy = p.y - q[1];
      const l = Math.sqrt(dx * dx + dy * dy) || 1; dx /= l; dy /= l;
      const far = { id: vid--, x: p.x + dx * approach, y: p.y + dy * approach, kind: 'end', legs: [], trans: [], lineEnd: true, line: L.id, portalOf: pid };
      const ext = { id: eid++, a: pid, b: far.id, pts: [[p.x, p.y], [far.x, far.y]], len: approach, speed: Math.min(L.speed || speeds.line, opts.lineSpeedCap || 999), virtual: true, line: L.id, portal: pid };
      V.set(far.id, far);
      E.set(ext.id, ext);
      far.legs.push(ext.id);
      p.legs.push(ext.id);
      p.kind = 'plain'; p.trans = [[0, 1]];
      p.ext = ext.id; p.far = far.id;
    }
  }
  // Speeds where OSM says nothing: by the kind of track.
  for (const e of E.values()) {
    if (!e.speed) e.speed = e.virtual ? speeds.line : speeds[e.service] || speeds.main;
    e.vmax = e.speed / 3.6;
  }
  // Sections: chains of edges between boundaries (points, signals, platform ends, portals, ends).
  const sig = new Set(net.signals.map((s) => s.v));
  const boundary = (v) => v.kind !== 'plain' || sig.has(v.id) || v.platformEnd !== undefined && v.platformEnd !== null || v.portal || v.lineEnd;
  const sections = []; const secOf = new Map();
  for (const e of E.values()) {
    if (secOf.has(e.id)) continue;
    const s = { id: `T${sections.length + 1}`, edges: [], len: 0, platform: null, line: e.virtual ? e.line : null, virtual: !!e.virtual };
    const stack = [e.id];
    while (stack.length) {
      const id = stack.pop();
      if (secOf.has(id)) continue;
      secOf.set(id, s.id); s.edges.push(id);
      const x = E.get(id); s.len += x.len;
      for (const end of [x.a, x.b]) {
        const v = V.get(end);
        if (boundary(v)) continue;
        for (const o of v.legs) if (!secOf.has(o)) stack.push(o);
      }
    }
    sections.push(s);
  }
  const secById = new Map(sections.map((s) => [s.id, s]));
  for (const p of net.platforms) {
    for (const id of p.edges) { const s = secById.get(secOf.get(id)); if (s) s.platform = p.ref; }
    p.sections = [...new Set(p.edges.map((id) => secOf.get(id)))];
  }
  net.sections = sections; net.secOf = secOf; net.secById = secById;
  net.points = [...V.values()].filter((v) => v.legs.length >= 3).map((v) => v.id);
  net.sigById = new Map(net.signals.map((s) => [s.id, s]));
  net.signalAt = new Map(net.signals.map((s) => [`${s.v}|${s.from}`, s]));
  net.lineById = new Map(lines.map((L) => [L.id, L]));
  net.platformByRef = new Map(net.platforms.map((p) => [String(p.ref), p]));
  net.platformByEdge = new Map();
  for (const p of net.platforms) for (const id of p.edges) net.platformByEdge.set(id, p);
  // Where each platform's track ends, in each direction: the stopping point of a train.
  for (const p of net.platforms) {
    const len = p.edges.reduce((s, id) => s + E.get(id).len, 0);
    p.trackLen = len;
  }
  net.routes = routesOf(net, opts.overlap ?? 50);
  net.routeById = new Map(net.routes.map((r) => [r.id, r]));
  net.routesFrom = new Map();
  for (const r of net.routes) { const l = net.routesFrom.get(r.from) || []; l.push(r); net.routesFrom.set(r.from, l); }
  return net;
}

/** The next edge after arriving at vertex `u` by edge `eid`, with the points as they lie (state). */
export function nextEdge(net, u, eid, pos) {
  const v = net.V.get(u);
  if (!v || v.kind === 'end') return null;
  const i = v.legs.indexOf(eid);
  if (i < 0) return null;
  if (v.legs.length === 2) return v.legs[1 - i];
  // Points: the transition they are set to, if it includes the leg we come from.
  if (v.kind === 'crossing') {
    const t = v.trans.find(([a, b]) => a === i || b === i);
    return t ? v.legs[t[0] === i ? t[1] : t[0]] : null;
  }
  const k = (typeof pos?.[u] === 'object' ? pos[u].k : pos?.[u]) ?? 0;
  const t = v.trans[k];
  if (!t) return null;
  if (t[0] === i) return v.legs[t[1]];
  if (t[1] === i) return v.legs[t[0]];
  return null;     // the points lie against us: a train stops before them
}

export const otherEnd = (e, u) => (e.a === u ? e.b : e.a);
