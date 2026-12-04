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

  // No sharp turns through points: a transition between two legs must run more or less
  // straight (OSM's geometry sometimes makes a toe look like a branch).
  const heading = (e, vid) => {
    const p = e.a === vid ? e.pts : [...e.pts].reverse();
    let i = 1; let dx = 0; let dy = 0;
    while (i < p.length) { dx = p[i][0] - p[0][0]; dy = p[i][1] - p[0][1]; if (dx * dx + dy * dy > 64) break; i++; }
    const l = Math.sqrt(dx * dx + dy * dy) || 1;
    return [dx / l, dy / l];
  };
  for (const v of V.values()) {
    if (v.legs.length === 2) {
      // Two legs leaving the same way (a switch whose toe OSM left out): no way through.
      const [h1, h2] = v.legs.map((id) => heading(E.get(id), v.id));
      if (h1[0] * h2[0] + h1[1] * h2[1] > -0.34) { v.trans = []; v.cusp = true; }
      continue;
    }
    if (v.legs.length < 3) continue;
    const hs = v.legs.map((id) => heading(E.get(id), v.id));
    const keep = v.trans.filter(([i, j]) => hs[i][0] * hs[j][0] + hs[i][1] * hs[j][1] < -0.34);
    if (keep.length && keep.length < v.trans.length) {
      if (v.kind === 'switch') { const k = v.trans.findIndex(([i, j]) => !keep.some(([a, b]) => a === i && b === j)); if (k === 0) { v.trans = keep; v.normal = keep[0][1]; } else v.trans = keep; }
      else v.trans = keep;
      if (v.trans.length === 1) v.kind = 'plain-ish';
    }
  }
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
      const ext = { id: eid++, a: pid, b: far.id, pts: [[p.x, p.y], [far.x, far.y]], len: approach, speed: Math.max(80, Math.min(L.speed || speeds.line, opts.lineSpeedCap || 999)), virtual: true, line: L.id, portal: pid };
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
  net.reach = computeReach(net);
  return net;
}

/**
 * Where trains can go, whatever the state: from each line, the platforms it can reach (without
 * running along another platform first) and the lines it can run straight through to; from each
 * platform, the lines it can leave by (either way, a train may turn back at a platform).
 */
export function computeReach(net) {
  const exits = new Map();
  // A platform's exits: from each end outwards along plain track, the first signal facing out.
  for (const p of net.platforms) {
    const out = [];
    for (const end of p.ends) {
      let at = end; let eid = p.edges.find((id) => { const e = net.E.get(id); return e.a === end || e.b === end; });
      for (let i = 0; i < 40 && eid !== undefined; i++) {
        const e = net.E.get(eid); const w = at;
        const s = net.signalAt.get(`${w}|${eid}`);
        if (s && (i === 0 || !p.edges.includes(eid))) { out.push(s.id); break; }
        const v = net.V.get(w);
        if (!v || v.legs.length !== 2) break;
        const next = v.legs.find((id) => id !== eid);
        if (next === undefined) break;
        const ne = net.E.get(next);
        at = otherEnd(ne, w); eid = next;
      }
    }
    exits.set(String(p.ref), [...new Set([...out, ...net.signals.filter((s) => p.edges.includes(s.from)).map((s) => s.id)])]);
  }
  const bfs = (starts, stopAtPlatform) => {
    const plats = new Set(); const lines = new Set(); const fars = new Set(); const seen = new Set(starts); const q = [...starts];
    while (q.length) {
      const sid = q.shift();
      for (const r of net.routesFrom.get(sid) || []) {
        if (r.to.kind === 'line') { lines.add(r.line); fars.add(r.to.id); }
        if (r.into !== undefined) { plats.add(String(r.into)); if (stopAtPlatform) continue; }
        if (r.to.kind === 'signal' && !seen.has(r.to.id)) { seen.add(r.to.id); q.push(r.to.id); }
      }
    }
    return { plats, lines, fars };
  };
  const entry = new Map(); const portal = new Map();
  for (const L of net.lines) {
    const sigs = [];
    for (const pid of L.portals) {
      const before = sigs.length;
      const p = net.V.get(pid);
      if (!p) continue;
      // Inwards from the portal along plain track to the first signal facing in.
      let at = pid; let eid = p.legs.find((id) => !net.E.get(id).virtual);
      for (let i = 0; i < 60 && eid !== undefined; i++) {
        const e = net.E.get(eid); const w = otherEnd(e, at);
        const s = net.signalAt.get(`${w}|${eid}`);
        if (s) { sigs.push(s.id); break; }
        const v = net.V.get(w);
        if (v.legs.length !== 2) break;
        at = w; eid = v.legs.find((id) => id !== eid);
      }
      if (sigs.length > before) { const b = bfs([sigs[sigs.length - 1]], true); const t = bfs([sigs[sigs.length - 1]], false); portal.set(pid, { sig: sigs[sigs.length - 1], plats: b.plats, through: t.lines }); }
    }
    entry.set(L.id, sigs);
  }
  const toPlatforms = new Map(); const through = new Map(); const fromPlatform = new Map();
  for (const L of net.lines) {
    toPlatforms.set(L.id, bfs(entry.get(L.id), true).plats);
    through.set(L.id, bfs(entry.get(L.id), false).lines);
  }
  const exitTracks = new Map();
  for (const [ref, sigs] of exits) { const b = bfs(sigs, false); fromPlatform.set(ref, b.lines); exitTracks.set(ref, b.fars); }
  return { entry, exits, toPlatforms, through, fromPlatform, portal, exitTracks };
}

/** Platforms a train from line `a` can stop at and then leave by line `b` (null: ends there). */
export function platformsBetween(net, a, b) {
  const R = net.reach;
  const ps = a ? [...(R.toPlatforms.get(a) || [])] : net.platforms.map((p) => String(p.ref));
  return ps.filter((ref) => b === null || b === undefined || R.fromPlatform.get(ref)?.has(b));
}

/** The next edge after arriving at vertex `u` by edge `eid`, with the points as they lie (state). */
export function nextEdge(net, u, eid, pos) {
  const v = net.V.get(u);
  if (!v || v.kind === 'end') return null;
  const i = v.legs.indexOf(eid);
  if (i < 0) return null;
  if (v.legs.length === 2) return v.trans.length ? v.legs[1 - i] : null;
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
