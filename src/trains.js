// Trains on the network: where they are (a path of directed edges, the head on one of them), what
// they may do (their movement authority, up to the first red signal, points lying against them,
// a buffer stop, or the stop at their platform), and how they move: simple kinematics with
// acceleration, braking curves to every stop and speed limit ahead, the lowest limit under the
// whole train, and the diverging limit through points set for the turnout.
//
// A path step is { e, d (1: a to b, -1: b to a), lim (m/s, the limit the train found there) }.
// The head is on step `hi`, `ho` metres along it in the direction of travel. All numbers are
// rounded to the millimetre after each step so that a replay gives the same state everywhere.
import { nextEdge, otherEnd } from './network.js';
import { aspect } from './interlocking.js';

const mm = (x) => Math.round(x * 1000) / 1000;
export const KMH = 3.6;

/** The vertex a step runs to. */
export const stepEnd = (net, s) => { const e = net.E.get(s.e); return s.d === 1 ? e.b : e.a; };
export const stepStart = (net, s) => { const e = net.E.get(s.e); return s.d === 1 ? e.a : e.b; };

/** The limit on entering edge `eid` from vertex `u`, having arrived there by `fromE`. */
export function entryLimit(net, st, u, fromE, eid, tr) {
  const e = net.E.get(eid);
  let lim = e.vmax * (st.mods?.speed ?? 1);
  if (e.virtual) lim = Math.min(lim, (tr.vline ?? e.vmax));
  const v = net.V.get(u);
  if (v && v.kind === 'switch') {
    const i = v.legs.indexOf(fromE); const j = v.legs.indexOf(eid);
    if (i === v.reverse || j === v.reverse) lim = Math.min(lim, net.speeds.diverging / KMH);
  } else if (v && (v.kind === 'slip' || v.kind === 'junction')) lim = Math.min(lim, net.speeds.diverging / KMH);
  return mm(lim);
}

/**
 * What lies ahead of a train, up to `max` metres: { stop (metres to the point where it must be
 * standing), why, limits: [[metres, m/s]], signal (the red one it waits at), platform }.
 */
export function lookAhead(net, st, tr, max) {
  let s = tr.path[tr.hi];
  let e = net.E.get(s.e);
  let d = e.len - tr.ho;               // to the end of the current edge
  const limits = [];
  let k = tr.hi;
  let fromE = s.e;
  for (let guard = 0; guard < 200; guard++) {
    const u = s.d === 1 ? e.b : e.a;
    // The planned stop: the far end of the platform we are running along.
    if (tr.wantStop && !tr.stopped) {
      const p = net.platformByEdge.get(e.id);
      // The far end of the platform, or a signal standing inside it (when it ends at points).
      if (p && (p.ends.includes(u) || net.signalAt.has(`${u}|${e.id}`))) return { stop: d - (tr.stopMargin ?? 8), why: 'platform', limits, platform: p.ref };
    }
    if (d > max) return { stop: Infinity, why: 'clear', limits };
    // A signal facing us at u.
    const sg = net.signalAt.get(`${u}|${e.id}`);
    if (sg) {
      const a = aspect(net, st, sg.id);
      const order = tr.order && tr.order.signal === sg.id && tr.order.ok;
      if (a.a !== 'green' && !order) return { stop: d - 8, why: 'signal', signal: sg.id, limits };
      if (order) limits.push([d, 30 / KMH]);
    }
    const v = net.V.get(u);
    if (v.kind === 'end') {
      if (v.lineEnd) return { stop: Infinity, why: 'exit', limits, exitAt: d };
      return { stop: d - 5, why: 'buffer', limits };
    }
    // Next edge: the one already in the path, or where the points lie now.
    let nk = null;
    if (k + 1 < tr.path.length) nk = tr.path[k + 1].e;
    else {
      const ps = st.il.points[u];
      if (ps && ps.until > st.t) return { stop: d - 6, why: 'points', limits };
      nk = nextEdge(net, u, e.id, st.il.points);
      if (nk === null) return { stop: d - 6, why: 'points', limits };
    }
    const ne = net.E.get(nk);
    const lim = k + 1 < tr.path.length ? tr.path[k + 1].lim : entryLimit(net, st, u, fromE, nk, tr);
    limits.push([d, lim]);
    // A train ahead on that edge (it should be stopped by a signal first; on sight otherwise).
    const occ = st.occ[net.secOf.get(nk)];
    if (occ !== undefined && occ !== null && occ !== tr.id && !sameSection(net, e.id, nk)) return { stop: d - 15, why: 'occupied', limits };
    k++;
    s = k < tr.path.length ? tr.path[k] : { e: nk, d: ne.a === u ? 1 : -1 };
    e = ne; fromE = nk;
    d += e.len;
  }
  return { stop: d, why: 'far', limits };
}

const sameSection = (net, a, b) => net.secOf.get(a) === net.secOf.get(b);

/** The lowest limit under the train's body (m/s). */
export function bodyLimit(net, tr) {
  let rem = tr.len; let k = tr.hi; let lim = tr.path[k].lim;
  rem -= tr.ho;
  while (rem > 0 && k > 0) { k--; lim = Math.min(lim, tr.path[k].lim); rem -= net.E.get(tr.path[k].e).len; }
  return lim;
}

/** Moves a train by one step of `dt` seconds. Returns what happened: 'exit', 'stopped:<why>' or null. */
export function move(net, st, tr, dt) {
  const vmax = tr.vmax / KMH;
  const brake = tr.brake; const acc = tr.acc;
  const reach = (tr.v * tr.v) / (2 * brake) + 400;
  const ahead = lookAhead(net, st, tr, reach);
  let target = Math.min(vmax, bodyLimit(net, tr));
  for (const [d, lim] of ahead.limits) target = Math.min(target, Math.sqrt(lim * lim + 2 * brake * Math.max(0, d - 10)));
  const dStop = ahead.stop;
  if (dStop !== Infinity) target = Math.min(target, Math.sqrt(2 * brake * Math.max(0, dStop)));
  let v = tr.v;
  if (v < target) v = Math.min(target, v + acc * dt);
  else v = Math.max(target, v - brake * 1.6 * dt);
  let ds = v * dt;
  if (dStop !== Infinity && ds > dStop) { ds = Math.max(0, dStop); }
  if (dStop !== Infinity && dStop < 0.6 && v < 1.5) { v = 0; ds = Math.max(0, Math.min(ds, dStop)); }
  tr.v = mm(v);
  tr.ahead = ahead.why;
  tr.waitSignal = ahead.why === 'signal' ? ahead.signal : null;
  if (ds > 0) {
    const r = advance(net, st, tr, ds);
    if (r) return r;
  }
  if (tr.v === 0 && dStop !== Infinity && dStop < 3) return `stopped:${ahead.why}${ahead.platform !== undefined ? `:${ahead.platform}` : ''}`;
  return null;
}

/** Moves the head `ds` metres along, extending the path through vertices. */
function advance(net, st, tr, ds) {
  let rest = ds;
  for (let guard = 0; guard < 50 && rest > 0; guard++) {
    const s = tr.path[tr.hi];
    const e = net.E.get(s.e);
    const left = e.len - tr.ho;
    if (rest < left) { tr.ho = mm(tr.ho + rest); rest = 0; break; }
    rest -= left;
    const u = s.d === 1 ? e.b : e.a;
    const v = net.V.get(u);
    if (v.kind === 'end') { tr.ho = e.len; if (v.lineEnd) return 'exit'; tr.v = 0; break; }
    // An order to pass a red signal is used up once passed.
    if (tr.order && net.signalAt.get(`${u}|${e.id}`)?.id === tr.order.signal) { tr.order = null; tr.orders = (tr.orders || 0) + 1; }
    let nk;
    if (tr.hi + 1 < tr.path.length) nk = tr.path[tr.hi + 1].e;
    else {
      nk = nextEdge(net, u, e.id, st.il.points);
      if (nk === null) { tr.ho = e.len; tr.v = 0; break; }
      const ne = net.E.get(nk);
      tr.path.push({ e: nk, d: ne.a === u ? 1 : -1, lim: entryLimit(net, st, u, e.id, nk, tr) });
    }
    tr.hi++;
    tr.ho = 0;
    // Points passed: wear (for the GlassBox map), and a note of the diverging moves.
    if (v.legs.length >= 3) { tr.passed = tr.passed || []; tr.passed.push(u); }
  }
  tr.ho = mm(tr.ho);
  trimPath(net, tr);
  return null;
}

/** Drops the steps behind the tail. */
function trimPath(net, tr) {
  let rem = tr.len - tr.ho; let k = tr.hi;
  while (rem > 0 && k > 0) { k--; rem -= net.E.get(tr.path[k].e).len; }
  if (k > 0) { tr.path = tr.path.slice(k); tr.hi -= k; }
}

/**
 * Sections and points under each train: st.occ (section -> train id), st.foul (point -> train id).
 * Points are fouled by a train within `foul` metres of them on any leg.
 */
export function occupancy(net, st, foul = 20) {
  const occ = {}; const fl = {};
  for (const tr of st.trains) {
    if (tr.state === 'queued') continue;
    let rem = tr.len; let k = tr.hi; let hi = tr.ho;
    while (rem > 0 && k >= 0) {
      const s = tr.path[k]; const e = net.E.get(s.e);
      const lo = Math.max(0, hi - rem);
      occ[net.secOf.get(s.e)] = tr.id;
      const u0 = s.d === 1 ? e.a : e.b; const u1 = s.d === 1 ? e.b : e.a;
      if (lo < foul && net.V.get(u0).legs.length >= 3) fl[u0] = tr.id;
      if (hi > e.len - foul && net.V.get(u1).legs.length >= 3) fl[u1] = tr.id;
      rem -= hi - lo;
      k--;
      if (k >= 0) hi = net.E.get(tr.path[k].e).len;
    }
    // Standing exactly on a vertex at the end of an edge.
  }
  st.occ = occ; st.foul = fl;
}

/** Turns a train round where it stands: its tail becomes its head. */
export function reverse(net, tr) {
  // Steps from the tail to the head.
  let rem = tr.len - tr.ho; let k = tr.hi;
  while (rem > 0 && k > 0) { k--; rem -= net.E.get(tr.path[k].e).len; }
  // The tail is `-rem` metres into step k (rem <= 0), or at the path's start.
  const tailOff = rem <= 0 ? -rem : 0;
  const steps = tr.path.slice(k, tr.hi + 1).reverse().map((s) => ({ e: s.e, d: -s.d, lim: s.lim }));
  tr.path = steps;
  tr.hi = steps.length - 1;
  tr.ho = mm(net.E.get(steps[tr.hi].e).len - tailOff);
  tr.v = 0;
}

/** The point (x, y in metres) and heading of a train's head, and its body as a polyline, for drawing. */
export function trainShape(net, tr, coords = 'xy') {
  const pts = [];
  let rem = tr.len; let k = tr.hi; let hi = tr.ho;
  while (rem > 0 && k >= 0) {
    const s = tr.path[k]; const e = net.E.get(s.e);
    const lo = Math.max(0, hi - rem);
    pts.push({ e: s.e, d: s.d, from: lo, to: hi });
    rem -= hi - lo; k--;
    if (k >= 0) hi = net.E.get(tr.path[k].e).len;
  }
  void coords; void otherEnd;
  return pts;
}
