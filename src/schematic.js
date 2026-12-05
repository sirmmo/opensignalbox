// The panel's diagram: a station's real geometry turned into a track diagram, the way a signal
// box's panel draws it: the tracks horizontal, one lane apart, in the order they really lie, the
// switches as short diagonals between them.
//
//   1. turn the station so its main axis runs left to right (the platforms' direction);
//   2. straighten it: take off a smooth centre line, so a station on a curve lies flat;
//   3. stations on two levels (an underground station under the main one, the lower level of a
//      terminal) get a band of their own below the main one;
//   4. runs of plain track between points; short ones joining two points, and steep ones, are
//      links (crossovers), drawn as one diagonal from point to point;
//   5. runs joined through points the straight way (a switch's toe and its straighter leg, a
//      crossing's flattest pair) make tracks: a track is one horizontal line on the panel;
//   6. lanes: tracks side by side along the axis are ordered as they really lie (their lateral
//      distance where they run together; cycles, from tracks that cross, are broken at the weakest
//      evidence), then given the lowest lane above everything below them, near where they lie,
//      with no two tracks on one lane where they overlap; wide empty gaps are closed;
//   7. scale: metres along the axis to a short x (longer for a tall station, so the panel stays
//      wider than it is tall), lanes to a fixed height.
// The result: positions for vertices and polylines for edges, in panel units (x right, y down).
import { other } from './graph.js';

const DEF = { kx: 0.34, laneM: 4.6, laneH: 16, bin: 40, smooth: 3, diag: 9, maxGap: 2, levelGap: 4, link: 45, aspect: 1.5, maxStretch: 4 };

export function schematic(g, opts = {}) {
  const o = { ...DEF, ...opts };
  const edges = [...g.edges.values()].filter((e) => !e.virtual).sort((a, b) => a.id - b.id);
  const V = g.vertices;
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
  const bins = new Map();
  for (const e of edges) {
    const w = platSet.has(e.id) ? 3 : 1;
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

  // 3. Levels (see levelsOf): each level's tracks get lanes of their own, the lower levels below.
  const { level, levels } = levelsOf(g);

  // 4. Runs of plain track between points, in order from end to end, and the links among them.
  const isPoint = (v) => v.kind !== 'plain' && v.kind !== 'end';
  const runOf = new Map(); const runs = [];
  for (const e0 of edges) {
    if (runOf.has(e0.id)) continue;
    const run = { id: runs.length, edges: [e0.id], vs: [e0.a, e0.b] };
    runOf.set(e0.id, run);
    // Grow at both ends through plain vertices.
    for (const atEnd of [true, false]) {
      for (let guard = 0; guard < 100000; guard++) {
        const vid = atEnd ? run.vs[run.vs.length - 1] : run.vs[0];
        const v = V.get(vid);
        if (!v || isPoint(v) || v.legs.length !== 2) break;
        const lastE = atEnd ? run.edges[run.edges.length - 1] : run.edges[0];
        const nid = v.legs.find((id) => id !== lastE);
        const ne = g.edges.get(nid);
        if (!ne || ne.virtual || runOf.has(nid)) break;
        runOf.set(nid, run);
        const w = other(ne, vid);
        if (atEnd) { run.edges.push(nid); run.vs.push(w); } else { run.edges.unshift(nid); run.vs.unshift(w); }
      }
    }
    runs.push(run);
  }
  // A run that folds back along the axis (out and back round a loop, or two copies of one track
  // joined at their ends) is two runs, split where it turns: each gets a lane of its own.
  const xv = (vid) => flat([V.get(vid).x, V.get(vid).y])[0];
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (run.vs.length < 3) continue;
    const xs = run.vs.map(xv);
    // Read from its start towards its end: a turn is an inner vertex beyond either end along the
    // axis by more than a few metres.
    const dir = Math.sign(xs[xs.length - 1] - xs[0]) || 1;
    let k = -1; let lo = 0; let hi = 0;
    for (let j = 1; j < xs.length - 1; j++) { if (xs[j] * dir < xs[lo] * dir) lo = j; if (xs[j] * dir > xs[hi] * dir) hi = j; }
    if (lo > 0 && (xs[0] - xs[lo]) * dir > 4) k = lo;
    else if (hi > 0 && (xs[hi] - xs[xs.length - 1]) * dir > 4) k = hi;
    if (k < 0) continue;
    const tail = { id: runs.length, edges: run.edges.slice(k), vs: run.vs.slice(k) };
    run.edges = run.edges.slice(0, k); run.vs = run.vs.slice(0, k + 1);
    for (const id of tail.edges) runOf.set(id, tail);
    runs.push(tail);
    i--;   // the first part may fold again
  }
  const ptsOfRun = (run) => {
    const out = [];
    run.edges.forEach((id, i) => {
      const e = g.edges.get(id);
      const seq = e.a === run.vs[i] ? e.pts : [...e.pts].reverse();
      for (let k = i ? 1 : 0; k < seq.length; k++) out.push(flat(seq[k]));
    });
    return out;
  };
  for (const run of runs) {
    let len = 0; let lv = new Map();
    for (const id of run.edges) { const e = g.edges.get(id); len += e.len; lv.set(level(e), (lv.get(level(e)) || 0) + e.len); }
    run.len = len;
    run.level = [...lv.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
    let fp = ptsOfRun(run);
    // Read left to right.
    if (fp[fp.length - 1][0] < fp[0][0]) { run.edges.reverse(); run.vs.reverse(); fp = fp.reverse(); }
    run.fp = fp;
    const dx = fp[fp.length - 1][0] - fp[0][0]; const dy = fp[fp.length - 1][1] - fp[0][1];
    run.dx = dx; run.dy = dy;
    run.platform = run.edges.some((id) => platSet.has(id));
    const ends = [V.get(run.vs[0]), V.get(run.vs[run.vs.length - 1])];
    const between = ends.every((v) => v && isPoint(v));
    run.link = between && !run.platform && run.vs[0] !== run.vs[run.vs.length - 1] && (len < o.link
      || (len < 170 && Math.abs(dy) > 3 && Math.abs(dy) >= 0.16 * Math.abs(dx))
      || Math.abs(dx) < 0.35 * len);
  }

  // 5. Tracks: runs joined the straight way through points.
  const legDir = (v, eid) => {
    // The direction of a leg leaving v, flattened, over its first ~20 m.
    const e = g.edges.get(eid);
    const seq = e.a === v.id ? e.pts : [...e.pts].reverse();
    const p0 = flat(seq[0]);
    let q = flat(seq[seq.length - 1]);
    let acc = 0;
    for (let i = 1; i < seq.length; i++) { acc += Math.hypot(seq[i][0] - seq[i - 1][0], seq[i][1] - seq[i - 1][1]); if (acc >= 20) { q = flat(seq[i]); break; } }
    const dx = q[0] - p0[0]; const dy = q[1] - p0[1]; const l = Math.hypot(dx, dy) || 1;
    return [dx / l, dy / l];
  };
  const through = new Map();   // `${vertex}|${edge}` -> the edge the track goes on to
  for (const v of V.values()) {
    if (!isPoint(v)) continue;
    const legs = v.legs.filter((id) => g.edges.has(id) && !g.edges.get(id).virtual);
    if (legs.length < 3) continue;
    const cands = [];
    if (v.kind === 'switch' && v.toe !== undefined) cands.push([v.toe, v.normal, 0.06], [v.toe, v.reverse, 0]);
    else for (const [i, j] of v.trans || []) cands.push([i, j, 0]);
    let best = null;
    for (const [i, j, bonus] of cands) {
      const ei = v.legs[i]; const ej = v.legs[j];
      if (ei === undefined || ej === undefined || !g.edges.has(ei) || !g.edges.has(ej)) continue;
      const ri = runOf.get(ei); const rj = runOf.get(ej);
      if (!ri || !rj || ri.link || rj.link || ri === rj) continue;
      const di = legDir(v, ei); const dj = legDir(v, ej);
      if (Math.sign(di[0]) === Math.sign(dj[0])) continue;      // both the same way: no way through
      const score = bonus - Math.abs(di[1]) - Math.abs(dj[1]);
      if (!best || score > best.score) best = { ei, ej, score };
    }
    if (best) { through.set(`${v.id}|${best.ei}`, best.ej); through.set(`${v.id}|${best.ej}`, best.ei); v.__through = [best.ei, best.ej]; }
  }
  const trackOf = new Map(); const tracks = [];
  const seeds = runs.filter((r) => !r.link).sort((a, b) => b.len - a.len || a.id - b.id);
  for (const r0 of seeds) {
    if (trackOf.has(r0)) continue;
    const T = { id: tracks.length, runs: [r0], level: r0.level };
    trackOf.set(r0, T);
    // Forward from the right end, backward from the left end, while the next run goes on the same way.
    for (const fwd of [true, false]) {
      for (let guard = 0; guard < 10000; guard++) {
        const end = fwd ? T.runs[T.runs.length - 1] : T.runs[0];
        const vid = fwd ? end.vs[end.vs.length - 1] : end.vs[0];
        const eid = fwd ? end.edges[end.edges.length - 1] : end.edges[0];
        const nid = through.get(`${vid}|${eid}`);
        if (nid === undefined) break;
        const nr = runOf.get(nid);
        if (!nr || nr.link || trackOf.has(nr) || nr.level !== T.level) break;
        // It must leave from this vertex the same way along the axis.
        const startsHere = fwd ? nr.vs[0] === vid : nr.vs[nr.vs.length - 1] === vid;
        if (!startsHere) break;
        trackOf.set(nr, T);
        if (fwd) T.runs.push(nr); else T.runs.unshift(nr);
      }
    }
    tracks.push(T);
  }
  // Each track's profile: its lateral position along the axis.
  const platX = [Infinity, -Infinity];
  for (const r of runs) if (r.platform) for (const p of r.fp) { platX[0] = Math.min(platX[0], p[0]); platX[1] = Math.max(platX[1], p[0]); }
  if (!Number.isFinite(platX[0])) { platX[0] = -100; platX[1] = 100; }
  for (const T of tracks) {
    const pts = T.runs.flatMap((r) => r.fp).sort((a, b) => a[0] - b[0]);
    T.prof = pts;
    T.x0 = pts[0][0]; T.x1 = pts[pts.length - 1][0];
    T.len = T.runs.reduce((a, r) => a + r.len, 0);
    // Where it lies: a median weighted towards the platforms (a line curving away far out of the
    // station keeps the place it has near it).
    const ws = pts.map((p) => {
      const d = p[0] < platX[0] - 80 ? platX[0] - 80 - p[0] : p[0] > platX[1] + 80 ? p[0] - platX[1] - 80 : 0;
      return [p[1], Math.exp(-d / 120) + 1e-6];
    }).sort((a, b) => a[0] - b[0]);
    const tot = ws.reduce((a, w) => a + w[1], 0);
    let acc = 0; T.ideal = ws[ws.length - 1][0];
    for (const [y, w] of ws) { acc += w; if (acc >= tot / 2) { T.ideal = y; break; } }
  }
  const yAt = (T, x) => {
    const P = T.prof;
    if (x <= P[0][0]) return P[0][1];
    if (x >= P[P.length - 1][0]) return P[P.length - 1][1];
    let lo = 0; let hi = P.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (P[m][0] <= x) lo = m; else hi = m; }
    const t = (x - P[lo][0]) / ((P[hi][0] - P[lo][0]) || 1);
    return P[lo][1] + (P[hi][1] - P[lo][1]) * t;
  };

  // Which side of its track each platform lies on (+1: the higher lane), from its area in OSM.
  const pside = {};
  const polyByKey = new Map((g.platformPolys || []).map((p) => [p.key, p]));
  for (const p of g.platforms) {
    const tp = p.edges.flatMap((id) => g.edges.get(id).pts.map(flat)).sort((a, b) => a[0] - b[0]);
    if (tp.length < 2) continue;
    const prof = { prof: tp };
    let sum = 0;
    for (const k of p.features || []) {
      const poly = polyByKey.get(k);
      if (!poly) continue;
      for (const l of poly.lines) for (const q of l) { const f = flat(q); if (f[0] >= tp[0][0] && f[0] <= tp[tp.length - 1][0]) sum += Math.sign(f[1] - yAt(prof, f[0])); }
    }
    pside[p.ref] = sum > 0 ? 1 : -1;
  }
  for (const T of tracks) {
    T.plats = [];
    for (const p of g.platforms) {
      if (!T.runs.some((r) => r.edges.some((id) => p.edges.includes(id)))) continue;
      const xs = p.edges.flatMap((id) => g.edges.get(id).pts.map((q) => flat(q)[0]));
      T.plats.push({ x0: Math.min(...xs), x1: Math.max(...xs), side: pside[p.ref] ?? -1 });
    }
  }
  const platBetween = (lower, upper) => {
    const hit = (T, side, O) => T.plats.some((q) => q.side === side && Math.min(q.x1, O.x1) - Math.max(q.x0, O.x0) > 10);
    return hit(lower, 1, upper) || hit(upper, -1, lower);
  };
  // The tracks each track is joined to, by a switch or a link: pulled close on the panel.
  const ptTrack = (vid) => { const v = V.get(vid); const thr = v?.__through; return thr ? trackOf.get(runOf.get(thr[0])) : null; };
  const conn = new Map(tracks.map((T) => [T, []]));
  const join = (A, B) => { if (A && B && A !== B && A.level === B.level) { conn.get(A).push(B); conn.get(B).push(A); } };
  for (const v of V.values()) {
    if (!isPoint(v) || !v.__through) continue;
    const T = ptTrack(v.id);
    for (const id of v.legs) { const r = runOf.get(id); if (r && !r.link) join(T, trackOf.get(r)); }
  }
  for (const r of runs) if (r.link) join(ptTrack(r.vs[0]), ptTrack(r.vs[r.vs.length - 1]));

  // 6. Lanes, level by level.
  const margin = 14;     // metres between two tracks sharing a lane
  const laneOf = new Map();
  let floor = Infinity;
  for (const L of levels) {
    const ts = tracks.filter((T) => T.level === L).sort((a, b) => a.x0 - b.x0 || a.id - b.id);
    // Order constraints: lower -> upper, for every pair that would meet on a lane.
    const cons = [];
    for (let i = 0; i < ts.length; i++) {
      const A = ts[i];
      for (let j = i + 1; j < ts.length; j++) {
        const B = ts[j];
        if (B.x0 > A.x1 + margin) break;
        const lo = Math.max(A.x0, B.x0); const hi = Math.min(A.x1, B.x1);
        let ev; let ov = hi - lo;
        if (ov > 2) {
          const ds = [];
          for (let k = 0; k <= 10; k++) { const x = lo + (hi - lo) * k / 10; ds.push(yAt(A, x) - yAt(B, x)); }
          ds.sort((a, b) => a - b);
          ev = ds[5];
        } else {
          const x = (lo + hi) / 2;
          ev = yAt(A, x) - yAt(B, x); ov = Math.max(1, ov + margin);
        }
        if (Math.abs(ev) < 0.25) ev = (A.ideal - B.ideal) || (A.id < B.id ? 0.01 : -0.01);
        const [lower, upper] = ev > 0 ? [B, A] : [A, B];
        cons.push({ lower, upper, w: Math.abs(ev) * Math.min(ov, 300) + 0.01, sep: platBetween(lower, upper) ? 2 : 1 });
      }
    }
    // A DAG: Kahn's order from the bottom; when only cycles are left, drop the weakest constraint.
    const live = new Set(cons);
    const indeg = new Map(ts.map((T) => [T, 0]));
    const outs = new Map(ts.map((T) => [T, []]));
    for (const k of cons) { indeg.set(k.upper, indeg.get(k.upper) + 1); outs.get(k.lower).push(k); }
    const order = []; const done = new Set();
    const ready = ts.filter((T) => indeg.get(T) === 0);
    while (order.length < ts.length) {
      if (!ready.length) {
        let weakest = null;
        for (const k of live) if (!done.has(k.upper) && !done.has(k.lower) && (!weakest || k.w < weakest.w || (k.w === weakest.w && k.upper.id < weakest.upper.id))) weakest = k;
        live.delete(weakest);
        indeg.set(weakest.upper, indeg.get(weakest.upper) - 1);
        if (indeg.get(weakest.upper) === 0) ready.push(weakest.upper);
        continue;
      }
      ready.sort((a, b) => a.ideal - b.ideal || a.id - b.id);
      const T = ready.shift();
      done.add(T); order.push(T);
      for (const k of outs.get(T)) {
        if (!live.has(k)) continue;
        indeg.set(k.upper, indeg.get(k.upper) - 1);
        if (indeg.get(k.upper) === 0) ready.push(k.upper);
      }
    }
    const below = new Map(ts.map((T) => [T, []])); const above = new Map(ts.map((T) => [T, []]));
    for (const k of live) { below.get(k.upper).push(k); above.get(k.lower).push(k); }
    // Compact: the lowest lanes the order allows (lmin), the highest (lmax); then every track
    // moves, within them, towards the tracks it is joined to, so the diagonals stay short.
    const lmin = new Map(); const lmax = new Map(); const lane = new Map();
    for (const T of order) lmin.set(T, Math.max(0, ...below.get(T).map((k) => lmin.get(k.lower) + k.sep)));
    const H = Math.max(0, ...lmin.values());
    for (const T of [...order].reverse()) lmax.set(T, Math.min(H, ...above.get(T).map((k) => lmax.get(k.upper) - k.sep)));
    for (const T of order) lane.set(T, lmin.get(T));
    const target = (T) => { const c = conn.get(T).filter((x) => lane.has(x)); return c.length ? Math.round(c.reduce((a, x) => a + lane.get(x), 0) / c.length) : lane.get(T); };
    for (let pass = 0; pass < 8; pass++) {
      for (const T of order) {
        const lb = Math.max(0, ...below.get(T).map((k) => lane.get(k.lower) + k.sep));
        lane.set(T, Math.max(lb, Math.min(lmax.get(T), target(T))));
      }
      for (const T of [...order].reverse()) {
        const ub = Math.min(H, ...above.get(T).map((k) => lane.get(k.upper) - k.sep));
        lane.set(T, Math.max(lmin.get(T), Math.min(ub, target(T))));
      }
    }
    // Close the wide gaps: no more than maxGap empty lanes in a row.
    const used = [...new Set(lane.values())].sort((a, b) => a - b);
    const remap = new Map(); let prev = null; let at = 0;
    for (const l of used) { at = prev === null ? l : at + Math.min(l - prev, o.maxGap + 1); remap.set(l, at); prev = l; }
    for (const [T, l] of lane) lane.set(T, remap.get(l));
    // Lower levels below the ones above them.
    if (Number.isFinite(floor) && lane.size) {
      const top = Math.max(...lane.values());
      for (const [T, l] of lane) lane.set(T, l - top + floor - o.levelGap);
    }
    // Two tracks left on one lane where they overlap (an order given up to break a cycle): the
    // shorter one moves half a lane, so no two lines are ever drawn over each other.
    const taken = new Map();
    const free = (l, T) => !(taken.get(l) || []).some((q) => Math.min(q.x1, T.x1) - Math.max(q.x0, T.x0) > -margin / 2);
    for (const T of [...lane.keys()].sort((a, b) => b.len - a.len || a.id - b.id)) {
      let l = lane.get(T);
      if (!free(l, T)) for (const d of [0.5, -0.5, 1.5, -1.5, 2.5, -2.5]) if (free(l + d, T)) { l += d; break; }
      lane.set(T, l);
      const list = taken.get(l) || []; list.push(T); taken.set(l, list);
    }
    for (const [T, l] of lane) laneOf.set(T, l);
    if (lane.size) floor = Math.min(floor, ...lane.values());
  }

  // 7. Vertices: on the lane of the track through them; points joined only by links float
  // between their neighbours; plain vertices on links lie along the link.
  const vpos = new Map();
  const xOf = (vid) => flat([V.get(vid).x, V.get(vid).y])[0];
  for (const T of tracks) {
    const l = laneOf.get(T);
    for (const r of T.runs) {
      r.vs.forEach((vid, i) => {
        const v = V.get(vid);
        if (isPoint(v) && (i === 0 || i === r.vs.length - 1)) {
          // A point belongs to the track running straight through it.
          const thr = v.__through;
          if (!thr || !thr.includes(r.edges[i === 0 ? 0 : r.edges.length - 1])) return;
        }
        vpos.set(vid, [xOf(vid), l]);
      });
    }
  }
  // Points on no track (between links only), then the links' plain vertices.
  const floating = [...V.values()].filter((v) => v.legs.length && !vpos.has(v.id) && isPoint(v));
  for (const v of floating) vpos.set(v.id, [xOf(v.id), null]);
  for (let it = 0; it < 6; it++) {
    for (const v of floating) {
      const ns = [];
      for (const id of v.legs) {
        const r = runOf.get(id); if (!r) continue;
        const far = r.vs[0] === v.id ? r.vs[r.vs.length - 1] : r.vs[0];
        const p = vpos.get(far);
        if (p && p[1] !== null) ns.push(p[1]);
        else if (!r.link && trackOf.get(r)) ns.push(laneOf.get(trackOf.get(r)));
      }
      if (ns.length) vpos.get(v.id)[1] = ns.reduce((a, b) => a + b, 0) / ns.length;
    }
  }
  for (const v of floating) if (vpos.get(v.id)[1] === null) vpos.get(v.id)[1] = 0;
  for (const r of runs) {
    // Ends not placed yet (a run whose end point belongs to another track is placed with it).
    for (const vid of [r.vs[0], r.vs[r.vs.length - 1]]) if (!vpos.has(vid)) vpos.set(vid, [xOf(vid), r.link ? 0 : laneOf.get(trackOf.get(r)) ?? 0]);
  }
  for (const r of runs) {
    if (!r.link) continue;
    const A = vpos.get(r.vs[0]); const B = vpos.get(r.vs[r.vs.length - 1]);
    let acc = 0;
    r.vs.forEach((vid, i) => {
      if (i > 0) acc += g.edges.get(r.edges[i - 1]).len;
      if (i === 0 || i === r.vs.length - 1) return;
      const f = acc / (r.len || 1);
      vpos.set(vid, [A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f]);
    });
  }
  for (const v of V.values()) if (v.legs.length && !vpos.has(v.id)) vpos.set(v.id, [xOf(v.id), 0]);
  // Two vertices of one lane a few metres apart, not joined: the second one moves a little.
  const byLane = new Map();
  for (const [id, [x, lane]] of vpos) { const l = byLane.get(lane) || []; l.push([x, id]); byLane.set(lane, l); }
  for (const l of byLane.values()) {
    l.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (let i = 1; i < l.length; i++) {
      if (l[i][0] - l[i - 1][0] < 6) {
        const a = V.get(l[i - 1][1]); const b = V.get(l[i][1]);
        if (!a.legs.some((id) => g.edges.get(id) && other(g.edges.get(id), a.id) === b.id)) { const p = vpos.get(b.id); vpos.set(b.id, [p[0] + 4, p[1]]); }
      }
    }
  }
  for (const v of V.values()) delete v.__through;

  // 8. Scale. Panel y grows downwards: a higher lane is drawn higher.
  // A panel is wider than it is tall: a tall station (many tracks side by side, several levels)
  // is drawn longer, so its throat's diagonals stay readable.
  let kx = o.kx;
  {
    const xs = [...vpos.values()].map((p) => p[0]); const ls = [...vpos.values()].map((p) => p[1]);
    const w = (Math.max(...xs) - Math.min(...xs)) * o.kx; const h = (Math.max(...ls) - Math.min(...ls)) * o.laneH;
    if (w > 0 && w < h * o.aspect) kx = o.kx * Math.min(o.maxStretch, (h * o.aspect) / w);
  }
  const X = (x) => Math.round(x * kx * 10) / 10;
  const Y = (lane) => Math.round(-lane * o.laneH * 10) / 10;
  const out = { v: {}, e: {}, lanes: {} };
  for (const [id, [x, lane]] of vpos) out.v[id] = [X(x), Y(lane)];
  for (const e of edges) {
    const A = out.v[e.a]; const B = out.v[e.b];
    if (!A || !B) continue;
    const run = runOf.get(e.id);
    if (run.link) { out.e[e.id] = [A, B]; continue; }
    const L = Y(laneOf.get(trackOf.get(run)));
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
  out.kx = Math.round(kx * 1000) / 1000;
  out.shift = 0;
  out.tracks = tracks.length;
  out.pside = pside;
  out.levels = levels;
  const xs = Object.values(out.v).map((p) => p[0]); const ys = Object.values(out.v).map((p) => p[1]);
  out.bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  return out;
}

/**
 * The levels of a station with platforms on different layers (an underground station under the
 * main one, the two levels of a terminal): each layer with platforms is a level, the highest
 * first; tracks join a lower level through tracks of the same layer from its platforms. Only
 * levels below ground count: a station on a viaduct (layer 1 on some of its ways) is one level.
 * Returns { level(edge) -> layer, levels: [layers, highest first], band: Map(edge id -> layer) }.
 */
export function levelsOf(g) {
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
  const top = platLayers[0] ?? 0;
  return { level: (e) => band.get(e.id) ?? top, levels: platLayers.length ? platLayers : [0], band };
}

function nearestVal(map, k) {
  let best = null; let bd = Infinity;
  for (const [kk, v] of map) { const d = Math.abs(kk - k); if (d < bd) { bd = d; best = v; } }
  return best ?? 0;
}
