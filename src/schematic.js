// The panel's diagram: a station's real geometry turned into a track diagram, the way a signal
// box's panel draws it: the tracks horizontal, one lane apart, the switches as short diagonals.
//
//   1. turn the station so its main axis runs left to right (principal axis of the tracks);
//   2. straighten it: take off a smooth centre line, so a station on a curve lies flat;
//   3. stations on two levels (an underground station under the main one, the lower level of a
//      terminal) get a band of their own below the main one;
//   4. every run of plain track between points takes one lane, the median of where it lies;
//      points sit on the lane of the track that runs straight through them;
//   5. scale: metres along the axis to a short x, lanes to a fixed height.
// The result: positions for vertices and polylines for edges, in panel units (x right, y down).
import { other } from './graph.js';

const DEF = { kx: 0.34, laneM: 4.6, laneH: 16, bin: 40, smooth: 3, diag: 9 };

export function schematic(g, opts = {}) {
  const o = { ...DEF, ...opts };
  const edges = [...g.edges.values()].filter((e) => !e.virtual);
  // 1. The main axis (directions without sign: doubled angles), weighted by length.
  // The platforms' direction when there are platforms (the throat may curve away), else all tracks.
  let sx = 0; let sy = 0;
  const platSet = new Set(g.platforms.flatMap((p) => p.edges));
  const axisEdges = edges.filter((e) => platSet.has(e.id)).length ? edges.filter((e) => platSet.has(e.id)) : edges;
  for (const e of axisEdges) {
    for (let i = 1; i < e.pts.length; i++) {
      const dx = e.pts[i][0] - e.pts[i - 1][0]; const dy = e.pts[i][1] - e.pts[i - 1][1];
      const l = Math.hypot(dx, dy); const a = Math.atan2(dy, dx) * 2;
      sx += Math.cos(a) * l; sy += Math.sin(a) * l;
    }
  }
  let ang = Math.atan2(sy, sx) / 2;
  // Keep the station's "west" on the left: the axis points east-ish.
  if (Math.cos(ang) < 0) ang += Math.PI;
  const c = Math.cos(ang); const s = Math.sin(ang);
  const rot = (p) => [p[0] * c + p[1] * s, -p[0] * s + p[1] * c];

  // 2. Centre line: the median of the platform tracks' points (and all tracks where there are none) in bins along x.
  const platEdges = new Set(g.platforms.flatMap((p) => p.edges));
  const bins = new Map();
  for (const e of edges) {
    const w = platEdges.has(e.id) ? 3 : 1;
    for (const p of e.pts) {
      const [x, y] = rot(p);
      const k = Math.round(x / o.bin);
      const b = bins.get(k) || [];
      for (let i = 0; i < w; i++) b.push(y);
      bins.set(k, b);
    }
  }
  const keys = [...bins.keys()].sort((a, b) => a - b);
  const med = new Map(keys.map((k) => { const b = bins.get(k).sort((a, b) => a - b); return [k, b[Math.floor(b.length / 2)]]; }));
  // Smooth, and keep it gentle: a station's centre line does not bend sharply.
  const centre = new Map();
  for (const k of keys) {
    let sum = 0; let n = 0;
    for (let j = -o.smooth; j <= o.smooth; j++) if (med.has(k + j)) { sum += med.get(k + j); n++; }
    centre.set(k, sum / n);
  }
  const kmin = keys[0]; const kmax = keys[keys.length - 1];
  const cAt = (x) => {
    const f = x / o.bin; const k0 = Math.max(kmin, Math.min(kmax, Math.floor(f)));
    const k1 = Math.min(kmax, k0 + 1);
    const c0 = centre.get(k0) ?? nearestVal(centre, k0); const c1 = centre.get(k1) ?? c0;
    const t = Math.max(0, Math.min(1, f - k0));
    return c0 + (c1 - c0) * t;
  };
  const flat = (p) => { const [x, y] = rot(p); return [x, y - cAt(x)]; };

  // 3. Levels: when platforms lie on different layers (an underground station under the main
  // one, the two levels of a terminal), each layer with platforms gets a band of its own, the
  // highest on top. Tracks join a band through tracks of the same layer from its platforms.
  // Only levels below ground count: a station on a viaduct (layer 1 on some of its ways) is one level.
  const layerOf = (e) => Math.min(0, e.layer || 0);
  const platLayers = [...new Set(g.platforms.map((p) => layerOf(g.edges.get(p.edges[0]))))].sort((a, b) => b - a);
  const band = new Map();
  if (platLayers.length > 1) {
    for (const L of platLayers.slice(1)) {
      const stack = g.platforms.filter((p) => layerOf(g.edges.get(p.edges[0])) === L).flatMap((p) => p.edges);
      while (stack.length) {
        const id = stack.pop();
        if (band.has(id)) continue;
        const e = g.edges.get(id);
        if (!e || layerOf(e) !== L) continue;
        band.set(id, L);
        for (const vid of [e.a, e.b]) for (const l of g.vertices.get(vid).legs) if (!band.has(l)) stack.push(l);
      }
    }
  }
  const level = (e) => band.get(e.id) ?? platLayers[0] ?? 0;
  const levels = platLayers.length > 1 ? platLayers : [platLayers[0] ?? 0];
  const shifts = new Map([[levels[0], 0]]);
  if (levels.length > 1) {
    let floor = Infinity;
    for (const e of edges) if (level(e) === levels[0]) for (const p of e.pts) floor = Math.min(floor, flat(p)[1]);
    for (const L of levels.slice(1)) {
      let top = -Infinity; let bot = Infinity;
      for (const e of edges) if (level(e) === L) for (const p of e.pts) { const y = flat(p)[1]; top = Math.max(top, y); bot = Math.min(bot, y); }
      if (top === -Infinity) { shifts.set(L, 0); continue; }
      shifts.set(L, floor - top - o.laneM * 5);
      floor = bot + shifts.get(L);
    }
  }
  const shift = levels.length > 1 ? shifts.get(levels[1]) : 0;
  const pos = (p, e) => { const [x, y] = flat(p); return [x, y + (shifts.get(level(e)) || 0)]; };

  // 4. Runs of plain track between points take a lane.
  const isPoint = (v) => v.kind !== 'plain' && v.kind !== 'end';
  const runOf = new Map(); const runs = [];
  for (const e of edges) {
    if (runOf.has(e.id)) continue;
    const run = { edges: [], ys: [] };
    const stack = [e.id];
    while (stack.length) {
      const id = stack.pop();
      if (runOf.has(id)) continue;
      const x = g.edges.get(id);
      if (!x || x.virtual) continue;
      runOf.set(id, run); run.edges.push(id);
      for (const p of x.pts) run.ys.push(pos(p, x)[1]);
      for (const vid of [x.a, x.b]) {
        const v = g.vertices.get(vid);
        if (!isPoint(v)) for (const l of v.legs) if (!runOf.has(l)) stack.push(l);
      }
    }
    // A run that leaves the station: its lane is where it is near the points it starts from.
    const ptEnds = run.edges.flatMap((id) => { const x = g.edges.get(id); return [x.a, x.b]; }).filter((v) => isPoint(g.vertices.get(v)));
    if (ptEnds.length) {
      const near = [];
      for (const id of run.edges) {
        const x = g.edges.get(id);
        for (const p of x.pts) if (ptEnds.some((v) => { const w = g.vertices.get(v); return Math.hypot(w.x - p[0], w.y - p[1]) < 250; })) near.push(pos(p, x)[1]);
      }
      if (near.length >= 2) run.ys = near;
    }
    run.ys.sort((a, b) => a - b);
    run.lane = Math.round(run.ys[Math.floor(run.ys.length / 2)] / o.laneM);
    runs.push(run);
  }
  // Runs side by side on one lane where they overlap along the axis: the shorter one moves to
  // the nearest free lane on the side where it really lies.
  for (const run of runs) {
    let lo = Infinity; let hi = -Infinity; let len = 0;
    for (const id of run.edges) { const e = g.edges.get(id); len += e.len; for (const p of e.pts) { const x = pos(p, e)[0]; lo = Math.min(lo, x); hi = Math.max(hi, x); } }
    run.lo = lo; run.hi = hi; run.len = len;
    run.y = run.ys[Math.floor(run.ys.length / 2)] / o.laneM;
    // A short link between two points (a crossover): no lane of its own, drawn point to point.
    const ends = run.edges.flatMap((id) => { const e = g.edges.get(id); return [e.a, e.b]; }).filter((v, i, a) => a.indexOf(v) === a.lastIndexOf(v));
    run.link = len < 45 && ends.every((v) => isPoint(g.vertices.get(v)));
  }
  // Lanes where the runs really lie; runs that would share a lane where they overlap along the
  // axis are moved apart, the shorter one to the nearest free lane on its side.
  const placed = [];
  for (const run of [...runs].filter((r) => !r.link).sort((a, b) => b.len - a.len)) {
    const clash = (lane) => placed.some((q) => q.lane === lane && Math.min(q.hi, run.hi) - Math.max(q.lo, run.lo) > 8);
    if (clash(run.lane)) {
      const side = run.y >= run.lane ? 1 : -1;
      for (let k = 1; k < 8; k++) {
        if (!clash(run.lane + side * k)) { run.lane += side * k; break; }
        if (!clash(run.lane - side * k)) { run.lane -= side * k; break; }
      }
    }
    placed.push(run);
  }
  for (const r of runs) if (r.link) r.lane = 0;
  // Long runs that drift (a line curving away) keep their real offsets at the far end.
  const vpos = new Map();
  for (const v of g.vertices.values()) {
    if (!v.legs.length) continue;
    const e0 = g.edges.get(v.legs.find((id) => !g.edges.get(id)?.virtual) ?? v.legs[0]);
    if (!e0) continue;
    const [x, y] = pos([v.x, v.y], e0);
    let lane;
    if (isPoint(v)) {
      // The lane of the track running straight through: toe and normal leg (or the first pair).
      const pair = v.kind === 'switch' ? [v.toe, v.normal] : v.trans[0] || [0, 1];
      const rs = pair.map((i) => runOf.get(v.legs[i])).filter((r) => r && !r.link).sort((a, b) => b.len - a.len);
      const any = v.legs.map((id) => runOf.get(id)).filter((r) => r && !r.link).sort((a, b) => b.len - a.len);
      lane = (rs[0] || any[0])?.lane ?? 0;
    } else {
      const r = runOf.get(e0.id);
      lane = r && !r.link ? r.lane : 0;
      if (r && r.link) { const w = r.edges.flatMap((id) => { const x = g.edges.get(id); return [x.a, x.b]; }).map((id) => g.vertices.get(id)).find((u) => isPoint(u)); if (w) lane = null; }
    }
    vpos.set(v.id, [x, lane]);
  }
  // Plain vertices on crossover links: halfway between the points at the link's ends.
  for (const run of runs) {
    if (!run.link) continue;
    const vs = new Set(run.edges.flatMap((id) => { const e = g.edges.get(id); return [e.a, e.b]; }));
    const ends = [...vs].filter((v) => isPoint(g.vertices.get(v)) && vpos.get(v)?.[1] !== null && vpos.get(v)?.[1] !== undefined);
    const lane = ends.length ? ends.reduce((a, v) => a + vpos.get(v)[1], 0) / ends.length : 0;
    for (const v of vs) { const p = vpos.get(v); if (p && p[1] === null) p[1] = lane; }
  }
  for (const [, p] of vpos) if (p[1] === null) p[1] = 0;
  // Resolve collisions: two vertices of different runs on one lane within a few metres.
  // (Rare; nudging one of them half a lane is enough to tell them apart.)
  const byLane = new Map();
  for (const [id, [x, lane]] of vpos) { const l = byLane.get(lane) || []; l.push([x, id]); byLane.set(lane, l); }
  for (const l of byLane.values()) {
    l.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < l.length; i++) {
      if (l[i][0] - l[i - 1][0] < 6) {
        const a = g.vertices.get(l[i - 1][1]); const b = g.vertices.get(l[i][1]);
        if (!a.legs.some((id) => g.edges.get(id) && other(g.edges.get(id), a.id) === b.id)) { const p = vpos.get(b.id); vpos.set(b.id, [p[0] + 4, p[1] + 0.5]); }
      }
    }
  }
  // 5. Scale. Panel y grows downwards: a higher lane is drawn higher.
  const X = (x) => Math.round(x * o.kx * 10) / 10;
  const Y = (lane) => Math.round(-lane * o.laneH * 10) / 10;
  const out = { v: {}, e: {}, lanes: {} };
  for (const [id, [x, lane]] of vpos) out.v[id] = [X(x), Y(lane)];
  for (const e of edges) {
    const A = out.v[e.a]; const B = out.v[e.b];
    if (!A || !B) continue;
    const run = runOf.get(e.id);
    if (run.link) { out.e[e.id] = [A, B]; continue; }
    const L = Y(run.lane);
    const pts = [A];
    // Leave a point on a short diagonal, run along the lane, join the next point on a diagonal.
    const span = Math.abs(B[0] - A[0]);
    const dA = Math.abs(A[1] - L) / o.laneH * o.diag; const dB = Math.abs(B[1] - L) / o.laneH * o.diag;
    const dir = Math.sign(B[0] - A[0]) || 1;
    if ((A[1] !== L || B[1] !== L) && dA + dB < span * 0.9) {
      if (A[1] !== L) pts.push([A[0] + dir * dA, L]);
      if (B[1] !== L) pts.push([B[0] - dir * dB, L]);
    }
    pts.push(B);
    out.e[e.id] = pts.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
  }
  out.angle = Math.round(ang * 1e6) / 1e6;
  out.shift = shift;
  const xs = Object.values(out.v).map((p) => p[0]); const ys = Object.values(out.v).map((p) => p[1]);
  out.bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  return out;
}

function nearestVal(map, k) {
  let best = null; let bd = Infinity;
  for (const [kk, v] of map) { const d = Math.abs(kk - k); if (d < bd) { bd = d; best = v; } }
  return best ?? 0;
}
