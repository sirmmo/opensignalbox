// The interlocking: routes between signals, and the rules that keep trains apart. Simplified, but
// sound: a route can be set only when nothing it needs is occupied or promised to another route.
//
// A route runs from a signal to the next signal facing the same way (or a buffer stop, or out to a
// line), through particular legs of particular points. It needs:
//   - its sections (track circuits): free, and not locked by another route nor in its overlap;
//   - its points: free to move to the legs it needs (not locked by another route, not failed, no
//     train standing on them or near enough to foul them), or already lying that way;
//   - its overlap (signal destinations only): the sections and points just beyond the destination
//     signal, `overlap` metres, free and not locked by another route's path (overlaps may share);
//     a route that continues from a route's destination may use that route's overlap.
// Setting it locks all of these and moves the points; the signal clears once the points lie right
// and are locked, and the path and overlap are clear (and, out to a line, the line's block).
// The train passing the signal puts it back to red. Sections are released one by one behind the
// train (sequential release: a section is freed when the train has been in it and has left it),
// each point with the section before it; the overlap when the train has stopped at the
// destination, or when the next route from there is set. A route not yet taken by a train can be
// cancelled: at once if no train is approaching its signal, otherwise after `releaseDelay`
// seconds (approach locking), with the signal at red meanwhile.
import { otherEnd } from './network.js';

/** Every route of the network, from each signal. */
export function routesOf(net, overlapLen = 50) {
  const out = [];
  for (const s of net.signals) {
    const found = [];
    const start = net.E.get(s.toward);
    if (!start) continue;
    walk(net, [{ e: start.id, d: start.a === s.v ? 1 : -1 }], [], start.len, found);
    // Group by destination; the shortest path first.
    found.sort((a, b) => a.len - b.len);
    const seen = new Map();
    for (const f of found) {
      const key = `${f.to.kind}:${f.to.id}`;
      const k = seen.get(key) || 0;
      seen.set(key, k + 1);
      if (k >= 3) continue;
      const r = { id: `${s.id}>${f.to.kind === 'signal' ? f.to.id : `${f.to.kind}${f.to.id}`}${k ? `~${k}` : ''}`, from: s.id, to: f.to, alt: k, steps: f.steps, points: f.points, len: Math.round(f.len) };
      r.sections = [];
      for (const st of r.steps) { const sid = net.secOf.get(st.e); if (r.sections[r.sections.length - 1] !== sid) r.sections.push(sid); }
      // Each point is released with the section before it.
      for (const p of r.points) p.after = r.sections.indexOf(net.secOf.get(p.via));
      r.diverging = r.points.some((p) => p.rev);
      r.overlaps = f.to.kind === 'signal' ? overlapsOf(net, net.sigById.get(f.to.id), overlapLen) : [{ sections: [], points: [] }];
      if (f.to.kind === 'line') r.line = net.V.get(f.to.id).line;
      if (f.to.kind === 'signal') { const d = net.sigById.get(f.to.id); if (d.platform !== undefined) r.platform = d.platform; }
      // A route into a platform track: the platform it ends at (the last platform section on it).
      for (const sid of r.sections) { const sec = net.secById.get(sid); if (sec.platform !== null && sec.platform !== undefined) r.into = sec.platform; }
      out.push(r);
    }
  }
  return out;
}

function walk(net, steps, points, len, found) {
  const last = steps[steps.length - 1];
  const e = net.E.get(last.e);
  const u = last.d === 1 ? e.b : e.a;
  const v = net.V.get(u);
  const s2 = net.signalAt.get(`${u}|${e.id}`);
  if (s2) { found.push({ to: { kind: 'signal', id: s2.id }, steps, points, len }); return; }
  if (v.kind === 'end') { found.push({ to: { kind: v.lineEnd ? 'line' : 'buffer', id: u }, steps, points, len }); return; }
  if (len > 8000 || steps.length > 400 || found.length > 60) return;
  const i = v.legs.indexOf(e.id);
  v.trans.forEach(([a, b], k) => {
    const j = a === i ? b : b === i ? a : -1;
    if (j < 0) return;
    const ne = net.E.get(v.legs[j]);
    if (!ne || steps.some((st) => st.e === ne.id)) return;
    const pts = v.legs.length >= 3 ? [...points, { v: u, k, via: e.id, rev: v.kind === 'switch' && k === 1 }] : points;
    walk(net, [...steps, { e: ne.id, d: ne.a === u ? 1 : -1 }], pts, len + ne.len, found);
  });
}

/** The overlaps beyond a signal: [{ sections, points }], the straightest first. */
function overlapsOf(net, sig, len) {
  const out = [];
  const go = (u, eid, d, secs, pts) => {
    const e = net.E.get(eid);
    const sid = net.secOf.get(eid);
    const s2 = secs.includes(sid) ? secs : [...secs, sid];
    const nd = d + e.len;
    const w = otherEnd(e, u);
    const v = net.V.get(w);
    if (nd >= len || v.kind === 'end' || out.length >= 4) { out.push({ sections: s2, points: pts }); return; }
    const i = v.legs.indexOf(eid);
    let any = false;
    v.trans.forEach(([a, b], k) => {
      const j = a === i ? b : b === i ? a : -1;
      if (j < 0) return;
      any = true;
      go(w, v.legs[j], nd, s2, v.legs.length >= 3 ? [...pts, { v: w, k }] : pts);
    });
    if (!any) out.push({ sections: s2, points: pts });
  };
  go(sig.v, sig.toward, 0, [], []);
  // Normal positions first.
  return out.sort((a, b) => a.points.filter((p) => p.k !== 0).length - b.points.filter((p) => p.k !== 0).length);
}

/** A fresh interlocking state for a network. */
export function newInterlocking(net) {
  const points = {};
  for (const v of net.points) points[v] = { k: 0, lock: null, ov: [], failed: false, until: 0, to: 0 };
  const sections = {};
  for (const s of net.sections) sections[s.id] = { lock: null, ov: [] };
  const signals = {};
  for (const s of net.signals) signals[s.id] = { failed: false };
  return { points, sections, signals, routes: {} };
}

/**
 * Can route `rid` be set now? st: { il, occ (section -> train), foul (point -> train), t }.
 * Returns { ok: true, overlap } or { ok: false, why, at }.
 */
export function check(net, st, rid) {
  const r = net.routeById.get(rid);
  if (!r) return { ok: false, why: 'no-route' };
  const il = st.il;
  if (Object.values(il.routes).some((x) => net.routeById.get(x.id).from === r.from)) return { ok: false, why: 'origin-busy', at: r.from };
  // Routes ending at this route's origin: their overlaps may be used (the same train goes on).
  const feeding = new Set(Object.keys(il.routes).filter((id) => { const x = net.routeById.get(id); return x.to.kind === 'signal' && x.to.id === r.from; }));
  for (const sid of r.sections) {
    const s = il.sections[sid];
    if (st.occ[sid] !== undefined && st.occ[sid] !== null) return { ok: false, why: 'occupied', at: sid };
    if (s.lock) return { ok: false, why: 'locked', at: sid, by: s.lock };
    if (s.ov.some((o) => !feeding.has(o))) return { ok: false, why: 'overlap', at: sid, by: s.ov.find((o) => !feeding.has(o)) };
  }
  for (const p of r.points) {
    const why = pointBusy(net, st, p, rid, false, feeding);
    if (why) return { ok: false, why, at: p.v };
  }
  // An overlap that can be had.
  let reason = null;
  for (let k = 0; k < r.overlaps.length; k++) {
    const o = r.overlaps[k];
    let bad = null;
    for (const sid of o.sections) {
      if (r.sections.includes(sid)) continue;
      if (st.occ[sid] !== undefined && st.occ[sid] !== null) { bad = { why: 'overlap-occupied', at: sid }; break; }
      if (il.sections[sid].lock) { bad = { why: 'overlap-locked', at: sid, by: il.sections[sid].lock }; break; }
    }
    if (!bad) for (const p of o.points) { const why = pointBusy(net, st, p, rid, true, feeding); if (why) { bad = { why: `overlap-${why}`, at: p.v }; break; } }
    if (!bad) return { ok: true, overlap: k };
    reason = reason || bad;
  }
  return { ok: false, ...(reason || { why: 'overlap' }) };
}

function pointBusy(net, st, p, rid, overlap, feeding) {
  const ps = st.il.points[p.v];
  const v = net.V.get(p.v);
  if (ps.lock && ps.lock !== rid) return 'points-locked';
  const needsMove = v.kind !== 'crossing' && ps.k !== p.k;
  if (overlap) {
    // Overlaps may share points lying the same way.
    if (ps.ov.length && needsMove) return 'points-locked';
  } else if (ps.ov.some((o) => !feeding.has(o)) && needsMove) return 'points-locked';
  if (!needsMove) return null;
  if (ps.failed) return 'points-failed';
  if (st.foul[p.v] !== undefined && st.foul[p.v] !== null) return 'points-occupied';
  return null;
}

/** Sets a route (after check): locks, moves points. Returns the check's result. */
export function set(net, st, rid, opts = {}) {
  const c = check(net, st, rid);
  if (!c.ok) return c;
  const r = net.routeById.get(rid);
  const il = st.il;
  const move = opts.pointTime ?? 6;
  let ready = st.t;
  for (const sid of r.sections) il.sections[sid].lock = rid;
  for (const p of r.points) {
    const ps = il.points[p.v];
    ps.lock = rid;
    if (net.V.get(p.v).kind !== 'crossing' && ps.k !== p.k) { ps.k = p.k; ps.until = st.t + move; ready = Math.max(ready, ps.until); }
  }
  const o = r.overlaps[c.overlap];
  for (const sid of o.sections) if (!r.sections.includes(sid)) il.sections[sid].ov.push(rid);
  for (const p of o.points) {
    const ps = il.points[p.v];
    ps.ov.push(rid);
    if (ps.k !== p.k && net.V.get(p.v).kind !== 'crossing') { ps.k = p.k; ps.until = st.t + move; ready = Math.max(ready, ps.until); }
  }
  // The route this one continues: its overlap is no longer needed.
  for (const id of Object.keys(il.routes)) {
    const x = net.routeById.get(id);
    if (x.to.kind === 'signal' && x.to.id === r.from) releaseOverlap(net, st, id);
  }
  il.routes[rid] = { id: rid, state: 'setting', t: st.t, ready, train: null, entered: -1, released: 0, ov: c.overlap, ovFree: false, cancelAt: null, stopT: null };
  return c;
}

export function releaseOverlap(net, st, rid) {
  const R = st.il.routes[rid];
  if (!R || R.ovFree) return;
  const r = net.routeById.get(rid);
  const o = r.overlaps[R.ov];
  for (const sid of o.sections) { const s = st.il.sections[sid]; s.ov = s.ov.filter((x) => x !== rid); }
  for (const p of o.points) { const ps = st.il.points[p.v]; ps.ov = ps.ov.filter((x) => x !== rid); }
  R.ovFree = true;
}

function freeAll(net, st, rid) {
  const r = net.routeById.get(rid);
  const il = st.il;
  for (const sid of r.sections) if (il.sections[sid].lock === rid) il.sections[sid].lock = null;
  for (const p of r.points) if (il.points[p.v].lock === rid) il.points[p.v].lock = null;
  releaseOverlap(net, st, rid);
  delete il.routes[rid];
}

/** Cancels a route: 'done', 'delayed' (approach locking), or a reason it cannot be. */
export function cancel(net, st, rid, approaching, releaseDelay = 60) {
  const R = st.il.routes[rid];
  if (!R) return { ok: false, why: 'not-set' };
  if (R.state === 'passed') return { ok: false, why: 'taken' };
  if (R.cancelAt !== null) return { ok: true, delayed: true, at: R.cancelAt };
  if (approaching) { R.cancelAt = st.t + releaseDelay; R.state = 'cancelling'; return { ok: true, delayed: true, at: R.cancelAt }; }
  freeAll(net, st, rid);
  return { ok: true, delayed: false };
}

/** The signal's aspect: 'green' or 'red' (and why red, for the panel). */
export function aspect(net, st, sigId) {
  const il = st.il;
  if (il.signals[sigId]?.failed) return { a: 'red', why: 'failed' };
  const rid = Object.keys(il.routes).find((id) => net.routeById.get(id).from === sigId);
  if (!rid) return { a: 'red', why: 'no-route' };
  const R = il.routes[rid];
  if (R.state !== 'set') return { a: 'red', why: R.state, route: rid };
  const r = net.routeById.get(rid);
  for (const sid of r.sections) if (st.occ[sid] !== undefined && st.occ[sid] !== null) return { a: 'red', why: 'occupied', route: rid };
  if (!R.ovFree) for (const sid of r.overlaps[R.ov].sections) if (!r.sections.includes(sid) && st.occ[sid] !== undefined && st.occ[sid] !== null) return { a: 'red', why: 'overlap', route: rid };
  return { a: 'green', route: rid };
}

/**
 * One step of the interlocking at time st.t: points finish moving, routes become set, trains take
 * them, sections are released behind trains, overlaps when trains stop, delayed cancels happen.
 * `trains` maps id -> { v (m/s), head: { sec } }, for the overlap release.
 */
export function update(net, st, trains = {}, opts = {}) {
  const il = st.il;
  for (const id of Object.keys(il.routes)) {
    const R = il.routes[id];
    const r = net.routeById.get(id);
    if (R.state === 'cancelling') { if (st.t >= R.cancelAt) freeAll(net, st, id); continue; }
    if (R.state === 'setting' && st.t >= R.ready) R.state = 'set';
    if (R.state === 'set') {
      const occ = st.occ[r.sections[0]];
      if (occ !== undefined && occ !== null) { R.state = 'passed'; R.train = occ; R.entered = 0; }
      else continue;
    }
    if (R.state !== 'passed') continue;
    // How far in the train has come, and what it has left behind.
    for (let k = R.entered + 1; k < r.sections.length; k++) if (st.occ[r.sections[k]] === R.train) R.entered = k;
    while (R.released < r.sections.length) {
      const sid = r.sections[R.released];
      if (R.released > R.entered || st.occ[sid] === R.train) break;
      if (il.sections[sid].lock === id) il.sections[sid].lock = null;
      for (const p of r.points) if (p.after === R.released && il.points[p.v].lock === id) il.points[p.v].lock = null;
      R.released++;
    }
    // The overlap, once the train has stopped in the last section for a while.
    const tr = trains[R.train];
    if (!R.ovFree && R.entered === r.sections.length - 1) {
      if (tr && tr.v < 0.05) { R.stopT = R.stopT ?? st.t; if (st.t - R.stopT >= (opts.overlapRelease ?? 20)) releaseOverlap(net, st, id); } else R.stopT = null;
    }
    if (!tr && R.entered === r.sections.length - 1) releaseOverlap(net, st, id);
    if (R.released >= r.sections.length) { releaseOverlap(net, st, id); freeAll(net, st, id); continue; }
    // st.releaseAtStop (rules 2, a station's choice): a train that has stopped wholly within its route's
    // last section (the platform track it was sent to) releases the route there, as a real
    // interlocking does once a train is in its destination track; the track stays its own by
    // occupancy, and the signal behind it can send the next train elsewhere.
    if (st.releaseAtStop && R.released === r.sections.length - 1 && R.entered === r.sections.length - 1 && tr && tr.v < 0.05) {
      R.stopT2 = R.stopT2 ?? st.t;
      if (st.t - R.stopT2 >= (opts.overlapRelease ?? 20)) { releaseOverlap(net, st, id); freeAll(net, st, id); }
    } else if (R.stopT2 !== undefined) delete R.stopT2;
  }
}

/** Why a route cannot be set, in words (keys for the texts). */
export const REASONS = ['no-route', 'origin-busy', 'occupied', 'locked', 'overlap', 'points-locked', 'points-failed', 'points-occupied', 'overlap-occupied', 'overlap-locked', 'overlap-points-locked', 'overlap-points-failed', 'overlap-points-occupied', 'taken', 'not-set'];
