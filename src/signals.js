// Signals: the ones OSM has, and the ones it does not (most of them, outside a few countries).
//
// A signal stands at a vertex of degree 2 and faces the trains that run from its `from` edge into
// its `toward` edge; a train must not pass it at red. Real signals come from railway=signal nodes
// with a main or combined aspect (railway:signal:main / combined; distant, minor, shunting and
// repeaters are left out) and railway:signal:direction (forward / backward along the way).
//
// Where OSM has none, OpenSignalbox infers them, as an interlocking designer would place them:
//   1. exit signals ("partenza") at both ends of every platform track, facing out of it;
//   2. home signals ("protezione") on every track where a line enters the station area, a little
//      inside the edge of the area, facing in;
//   3. protection signals before switches reached after a long stretch of plain track (more than
//      `protect` metres) with no signal facing them, `before` metres ahead of the first switch;
// and never one within `near` metres of a signal that faces the same way on the same track.
// Each inferred signal says why it is there (`kind`), and the bundle records which are inferred.
import { splitEdge, other, ptsFrom, pathBetween } from './graph.js';
import { headingFrom } from './geo.js';

const DEFAULTS = { protect: 280, before: 40, near: 60, home: 60 };

/** Places the signals of graph `g` (from buildGraph); returns them, and sets g.signals. */
export function placeSignals(g, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const signals = [];
  // A signal's edges split by a later signal: it keeps the half next to it.
  g.onSplit = (old, e1, e2) => {
    for (const s of signals) {
      for (const k of ['from', 'toward']) if (s[k] === old) s[k] = (e1.a === s.v || e1.b === s.v) ? e1.id : e2.id;
    }
  };
  const add = (s) => { s.id = `S${signals.length + 1}`; signals.push(s); return s; };

  // A signal at distance d from vertex `from` along edge e, for trains running away from `from`.
  const at = (e, fromV, d, extra) => {
    const local = e.a === fromV ? d : e.len - d;
    const v = splitEdge(g, e, Math.max(1, Math.min(e.len - 1, local)), { keep: true });
    v.kind = 'plain'; v.trans = [[0, 1]]; v.legOrder = v.legs.slice();
    // The two halves: the one towards `fromV` is the approach.
    const [l0, l1] = v.legs.map((id) => g.edges.get(id));
    const near = walkTo(g, v.id, l0.id, fromV) ? l0 : l1;
    const far = near === l0 ? l1 : l0;
    return add({ v: v.id, from: near.id, toward: far.id, ...extra });
  };
  // A signal at an existing plain vertex.
  const atVertex = (v, fromEdge, extra) => {
    const toward = v.legs.find((id) => id !== fromEdge);
    return add({ v: v.id, from: fromEdge, toward, ...extra });
  };

  // 0. Real ones.
  for (const v of g.vertices.values()) {
    const t = v.tags || {};
    if (t.railway !== 'signal' || v.kind !== 'plain') continue;
    const main = Object.keys(t).some((k) => /^railway:signal:(main|combined)$/.test(k));
    if (!main) continue;
    const dir = t['railway:signal:direction'] || 'forward';
    for (const want of dir === 'both' ? ['forward', 'backward'] : [dir]) {
      // Forward: trains running the way the OSM way was drawn (buildGraph noted the nodes next to it).
      const legs = v.legs.map((id) => g.edges.get(id));
      const nextFrom = (e) => { const ns = e.nodes || []; const i = ns.indexOf(v.id); return e.a === v.id ? ns[i + 1] : ns[i - 1]; };
      const towardFwd = legs.find((e) => v.sigNext && nextFrom(e) === v.sigNext.fwd) || legs.find((e) => v.sigNext && nextFrom(e) !== v.sigNext.back);
      const toward = want === 'forward' ? towardFwd : legs.find((e) => e !== towardFwd);
      if (!toward) continue;
      const from = legs.find((e) => e !== toward);
      if (!from) continue;
      add({ v: v.id, from: from.id, toward: toward.id, kind: 'real', real: true, osm: v.id, ref: t['railway:signal:ref'] || t.ref || null, fn: t['railway:signal:main:function'] || null });
    }
  }
  const facing = (fromEdge, toward) => signals.some((s) => s.from === fromEdge && s.toward === toward);

  // 1. Exit signals at the platform ends, facing out.
  for (const p of g.platforms) {
    for (const end of p.ends) {
      const v = g.vertices.get(end);
      const inside = v.legs.find((id) => p.edges.includes(id));
      const out = v.legs.find((id) => !p.edges.includes(id));
      if (inside === undefined || out === undefined) continue;       // a buffer stop: no signal
      if (v.kind !== 'plain') {
        // The platform ends right at a switch: the signal goes a few metres inside the platform.
        const e = g.edges.get(inside);
        if (hasNear(g, signals, end, inside, o.near)) continue;
        at(e, other(e, end), Math.max(1, e.len - 6), { kind: 'exit', platform: p.ref });
        continue;
      }
      if (hasNear(g, signals, end, inside, o.near) || aheadFacing(g, signals, end, out, 160)) continue;
      atVertex(v, inside, { kind: 'exit', platform: p.ref });
    }
  }

  // 2. Home signals where the lines come in.
  for (const v of [...g.vertices.values()]) {
    if (!v.portal) continue;
    const e = g.edges.get(v.legs.find((id) => !g.edges.get(id).virtual));
    if (!e) continue;
    // Already one facing in, near the edge of the area?
    if (scanFacing(g, signals, v.id, e.id, o.home + o.near)) continue;
    const d = Math.min(o.home, e.len / 3);
    const line = g.lines.find((L) => L.portals.includes(v.id));
    at(e, v.id, d, { kind: 'home', line: line?.id ?? null, portal: v.id });
  }

  // 3. Protection before switches reached over long plain track.
  for (const sw of [...g.vertices.values()]) {
    if (sw.kind === 'plain' || sw.kind === 'end') continue;
    for (const leg of sw.legs) {
      const run = plainRun(g, sw.id, leg, o.protect + 50);
      if (run.len < o.protect || run.stop === 'switch-close') continue;
      // Is there a signal facing the switch on this run already?
      const facesSwitch = (sg) => run.steps.some((st) => (sg.v === st.v && sg.toward === st.e) || (sg.v === st.from && sg.from === st.e && st.from !== sw.id));
      if (signals.some(facesSwitch)) continue;
      // The signal: `before` metres from the switch, facing it.
      let cum = 0;
      for (const st of run.steps) {
        const e = g.edges.get(st.e);
        if (cum + e.len >= o.before + 2) {
          const sg = at(e, st.from, o.before - cum, { kind: 'protection', points: sw.id });
          const t = sg.from; sg.from = sg.toward; sg.toward = t;     // at() faces away from the switch
          break;
        }
        cum += e.len;
      }
    }
  }
  // Platforms whose track was split by a signal: their edges again, end to end.
  for (const p of g.platforms) p.edges = pathBetween(g, p.ends[0], p.ends[1], p.len + 60) || p.edges;

  // Names, the way a panel would print them: exits by platform and side, homes by line.
  const axis = mainAxis(g);
  const used = new Set();
  const uniq = (n) => { let k = n; let i = 2; while (used.has(k)) k = `${n}.${i++}`; used.add(k); return k; };
  for (const s of signals) {
    const v = g.vertices.get(s.v);
    const tw = g.edges.get(s.toward);
    const h = headingFrom(ptsFrom(tw, s.v), 15);
    const side = h[0] * axis[0] + h[1] * axis[1] >= 0 ? 'b' : 'a';
    if (s.real && s.ref) s.name = uniq(s.ref);
    else if (s.kind === 'exit') s.name = uniq(`${s.platform}${side}`);
    else if (s.kind === 'home') {
      const L = g.lines.find((x) => x.id === s.line);
      const k = L ? L.portals.indexOf(s.portal) : 0;
      s.name = uniq(`P${(s.line || 'L?').replace(/^L/, '')}${'abcdefgh'[k] || k}`);
    }
    else s.name = uniq(`S${signals.indexOf(s) + 1}`);
    v.signal = true;
  }
  g.onSplit = null;
  g.signals = signals;
  return signals;
}

/** Does walking from vertex `from` through edge `eid` reach vertex `target` along plain track? */
function walkTo(g, from, eid, target) {
  let v = from; let e = g.edges.get(eid);
  for (let i = 0; i < 400 && e; i++) {
    const w = other(e, v);
    if (w === target) return true;
    const vx = g.vertices.get(w);
    if (!vx || vx.legs.length !== 2) return false;
    const next = vx.legs.find((id) => id !== e.id);
    v = w; e = g.edges.get(next);
  }
  return false;
}

/** Is there a signal facing from `edge` through vertex `v` (or near it, same track) already? */
function hasNear(g, signals, v, edge, near) {
  return signals.some((s) => {
    if (s.v === v && s.from === edge) return true;
    // A signal on the same plain track within `near` metres, facing the same way.
    return near > 0 && sameWayWithin(g, s, v, edge, near);
  });
}

function sameWayWithin(g, s, v, edge, near) {
  // Walk back from v along `edge` (away from where trains go) up to `near` metres.
  let at = v; let e = g.edges.get(edge); let d = 0;
  while (e && d <= near) {
    if (s.toward === e.id && s.v === at) return true;
    const w = other(e, at);
    if (s.v === w && s.toward === e.id) return true;
    d += e.len;
    const vx = g.vertices.get(w);
    if (!vx || vx.legs.length !== 2) return false;
    const next = vx.legs.find((id) => id !== e.id);
    at = w; e = g.edges.get(next);
  }
  return false;
}

/** A signal facing away from vertex v along `eid` within `max` metres of plain track? */
function aheadFacing(g, signals, v, eid, max) {
  if (signals.some((s) => s.v === v && s.toward === eid)) return true;
  let at = v; let e = g.edges.get(eid); let d = 0;
  while (e && d <= max) {
    const w = other(e, at);
    if (signals.some((s) => s.v === w && s.from === e.id)) return true;
    d += e.len;
    const vx = g.vertices.get(w);
    if (!vx || vx.legs.length !== 2) return false;
    at = w; e = g.edges.get(vx.legs.find((id) => id !== e.id));
  }
  return false;
}

/** From the edge of the area inwards: a signal facing in within `max` metres? */
function scanFacing(g, signals, portal, eid, max) {
  let at = portal; let e = g.edges.get(eid); let d = 0;
  while (e && d <= max) {
    const w = other(e, at);
    if (signals.some((s) => s.v === w && s.from === e.id)) return true;
    d += e.len;
    const vx = g.vertices.get(w);
    if (!vx || vx.legs.length !== 2) return false;
    at = w; e = g.edges.get(vx.legs.find((id) => id !== e.id));
  }
  return false;
}

/** Plain track walked from switch `sw` out through `leg`: { len, steps: [{e, v}], stop }. */
function plainRun(g, sw, leg, max) {
  let at = sw; let e = g.edges.get(leg); let len = 0; const steps = [];
  while (e && len < max) {
    const w = other(e, at);
    len += e.len;
    steps.push({ e: e.id, v: w, from: at });
    const vx = g.vertices.get(w);
    if (!vx) return { len, steps, stop: 'end' };
    if (vx.kind !== 'plain') return { len, steps, stop: vx.kind === 'end' ? 'end' : len < 120 ? 'switch-close' : 'switch' };
    at = w; e = g.edges.get(vx.legs.find((id) => id !== e.id));
  }
  return { len, steps, stop: 'far' };
}

function mainAxis(g) {
  let sx = 0; let sy = 0;
  for (const e of g.edges.values()) {
    if (e.virtual) continue;
    const dx = e.pts[e.pts.length - 1][0] - e.pts[0][0]; const dy = e.pts[e.pts.length - 1][1] - e.pts[0][1];
    // Directions without sign: double the angle.
    const a = Math.atan2(dy, dx) * 2; const l = Math.hypot(dx, dy);
    sx += Math.cos(a) * l; sy += Math.sin(a) * l;
  }
  const ang = Math.atan2(sy, sx) / 2;
  return [Math.cos(ang), Math.sin(ang)];
}
